import { randomUUID } from "node:crypto"
import type { ProductValidationModuleService } from "../../../modules/product-validation"
import type { ValidationRunRow } from "../../../modules/product-validation/service"
import type { LifecycleActor } from "../../research/ports"
import {
  LockContentionError,
  SYNC_LOCK_TTL_SECONDS,
} from "../../supplier/orchestrator/lock"
import {
  buildDependencies,
  dependencyChanges,
  type DependencyChange,
} from "../run/dependencies"
import { buildInputs } from "../run/inputs"
import type { ValidationDeps } from "../run/ports"
import { ValidationError, validationLockKey } from "../run/run"
import { VALIDATION_RULES_VERSION, type ValidationDependencies } from "../types"

/**
 * Expires a validation whose dependencies changed (product-lifecycle.md
 * section 7.1, "Expiry"). The eligibility read already refuses such a run;
 * this makes it permanent and moves the link from state 5 back to 3.
 */

const STATE_CANDIDATE = 3
const STATE_VALIDATED = 5

/** No image checker: image files are not a dependency, only their URLs. */
export type ExpiryDeps = Omit<ValidationDeps, "checkImages" | "store"> & {
  store: Pick<ProductValidationModuleService, "latestFinishedRun" | "expireRun">
}

export type ExpiryReason = DependencyChange | "link_deleted" | "product_deleted"

export type ExpiryResult = {
  link_id: string
  /** Latest finished run, if any. */
  run_id: string | null
  /**
   * - `unchanged`: nothing to do.
   * - `expired`: the run stopped counting.
   * - `repaired`: only the state was wrong, after a crash or a blocked run.
   * - `needs_launch_handling`: no eligible run, but the link is already past
   *   state 5. The run is expired; what happens to the launch is PROMPT-007's
   *   decision, so the state stays.
   * - `busy`: a run or another check holds the link; nothing was changed.
   */
  outcome:
    "unchanged" | "expired" | "repaired" | "needs_launch_handling" | "busy"
  /** Why the run was expired by this check; empty when it was not. */
  reasons: ExpiryReason[]
  transition: { from: number; to: number } | null
}

export type CheckOptions = {
  actor: LifecycleActor
  /** Reports what a check would do; takes no lock and writes nothing. */
  dry_run?: boolean
}

export async function checkExpiry(
  deps: ExpiryDeps,
  link_id: string,
  { actor, dry_run = false }: CheckOptions
): Promise<ExpiryResult> {
  if (dry_run) return (await assess(deps, link_id)).result

  const key = validationLockKey(link_id)
  const owner = randomUUID()
  const lease = () => deps.lock.acquire(key, owner, SYNC_LOCK_TTL_SECONDS)
  try {
    await lease()
    try {
      return await lockedCheck(deps, link_id, actor, lease)
    } finally {
      // A lock that cannot be released expires on its own.
      await deps.lock.release(key, owner).catch(() => undefined)
    }
  } catch (e) {
    if (e instanceof LockContentionError) return busy(link_id)
    throw e
  }
}

const busy = (link_id: string): ExpiryResult => ({
  link_id,
  run_id: null,
  outcome: "busy",
  reasons: [],
  transition: null,
})

async function lockedCheck(
  deps: ExpiryDeps,
  link_id: string,
  actor: LifecycleActor,
  renewLease: () => Promise<void>
): Promise<ExpiryResult> {
  const { run, result } = await assess(deps, link_id)
  const { reasons, transition } = result
  if (!reasons.length && !transition) return result

  // If loading took longer than the lease, a new run may have finished in
  // between. What was read above says nothing about that one.
  await renewLease()
  if ((await deps.store.latestFinishedRun(link_id))?.id !== run?.id)
    return busy(link_id)

  // The run first: a crash before the transition leaves a state the
  // eligibility read refuses and the next check repairs.
  if (run && reasons.length)
    await deps.store.expireRun(run.id, reasons.join(","))
  if (transition)
    await deps.lifecycle.recordTransition({
      link_id,
      product_id: run?.product_id,
      ...transition,
      actor,
      // Without any run the link itself is all there is to point at.
      evidence_ref: run?.id ?? link_id,
      rule_version: VALIDATION_RULES_VERSION,
    })
  return result
}

const passes = (run: ValidationRunRow) =>
  run.effective_status === "passed" ||
  run.effective_status === "passed_with_warnings"

/** Decides without writing. Any read error is thrown, never taken as a change. */
async function assess(
  deps: ExpiryDeps,
  link_id: string
): Promise<{ run: ValidationRunRow | null; result: ExpiryResult }> {
  const run = await deps.store.latestFinishedRun(link_id)
  const passing = run !== null && passes(run)
  const reasons = passing ? await changesSince(deps, run) : []
  const state = await deps.lifecycle.currentState(link_id)
  if (!run && state === null && !(await deps.source.findLink(link_id)))
    throw new ValidationError("not_found", 404, "link not found")

  const eligible = passing && reasons.length === 0
  const transition =
    !eligible && state === STATE_VALIDATED
      ? { from: STATE_VALIDATED, to: STATE_CANDIDATE }
      : null
  return {
    run,
    result: {
      link_id,
      run_id: run?.id ?? null,
      outcome:
        !eligible && state !== null && state > STATE_VALIDATED
          ? "needs_launch_handling"
          : reasons.length
            ? "expired"
            : transition
              ? "repaired"
              : "unchanged",
      reasons,
      transition,
    },
  }
}

async function changesSince(
  deps: ExpiryDeps,
  run: ValidationRunRow
): Promise<ExpiryReason[]> {
  const raw = await deps.source.load(run.link_id)
  if (!raw) return ["link_deleted"]
  if (!raw.product) return ["product_deleted"]
  return dependencyChanges(
    // Storage refuses a passing run without complete dependencies.
    run.dependencies as ValidationDependencies,
    buildDependencies(buildInputs(raw, []))
  )
}
