import { randomUUID } from "node:crypto"
import type {
  AttestationRow,
  CostInputRow,
  ValidationRunRow,
} from "../../../modules/product-validation/service"
import type { LifecycleActor } from "../../research/ports"
import {
  LockContentionError,
  SYNC_LOCK_TTL_SECONDS,
} from "../../supplier/orchestrator/lock"
import { CHECKS } from "../checks"
import { evaluateCommercial } from "../commercial"
import { evaluateRules, readiness } from "../rules"
import {
  VALIDATION_RULES_VERSION,
  type AttestationDecision,
  type AttestationKind,
  type CheckResult,
  type CheckStatus,
  type CostInputKind,
  type ImageFact,
  type Market,
  type ValidationDependencies,
  type ValidationInputs,
  type ValidationStatus,
} from "../types"
import {
  buildDependencies,
  dependencyChanges,
  type DependencyChange,
} from "./dependencies"
import { currentAttestations, inputHash } from "./hash"
import { buildInputs, catalogueView, imageUrls } from "./inputs"
import type { RawValidation, StoreContext, ValidationDeps } from "./ports"

/**
 * Validation service (product-lifecycle.md sections 7.1 and 7.2): one run per
 * link at a time, eligibility per link and store, attestations and entered
 * costs. It writes only the `product_validation` module and lifecycle events;
 * never a price, a publication status or anything at a supplier.
 *
 * Lifecycle state 5 stays per link and means "eligible in at least one store"
 * by the latest run of each store: a store's passing run moves 4 to 5, and a
 * failing one moves 5 to 3 only when no other store's latest run passes. A
 * run without a store (PROMPT-006, the CLI) is eligible for no store and
 * never moves the state.
 */

export class ValidationError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 404 | 409 | 423 | 503,
    message: string
  ) {
    super(message)
    this.name = "ValidationError"
  }
}

const STATE_CANDIDATE = 3
const STATE_EVALUATED = 4
const STATE_VALIDATED = 5
/** States 6 and 7 are store-launch states; a run there never moves the link. */
const STATE_APPROVED = 6
const STATE_PUBLISHED = 7

export const validationLockKey = (link_id: string) =>
  `product-validation:${link_id}`

/** Decisions on other content that the eligibility read still shows. */
const OLDER_ATTESTATIONS = 20

const PASSING: readonly ValidationStatus[] = ["passed", "passed_with_warnings"]

const linkNotFound = () =>
  new ValidationError("not_found", 404, "link not found")

/** Rules, commercial checks and readiness together. */
export function evaluate(inputs: ValidationInputs): {
  status: CheckStatus
  results: CheckResult[]
} {
  const results = [...evaluateRules(inputs), ...evaluateCommercial(inputs)]
  const ready = readiness(results)
  return { status: ready.status, results: [...results, ready.result] }
}

/** Why a run decided nothing: what it looked at is no longer current. */
export type ChangedReason = "inputs_changed" | "state_changed"

/**
 * The only result of a run whose inputs or lifecycle state changed. The checks it made are about
 * data that no longer exists, so they are not stored; a missing check is
 * `blocked` (section 7.1).
 */
const changedDuringRun = (
  reason: ChangedReason
): {
  status: CheckStatus
  results: CheckResult[]
} => ({
  status: "blocked",
  results: [
    {
      check_id: "readiness.all_mandatory",
      ...CHECKS["readiness.all_mandatory"],
      status: "blocked",
      evidence: "unknown",
      details: { reason },
      message:
        reason === "inputs_changed"
          ? "The product data changed during the run. Run it again."
          : "The lifecycle state changed during the run. Run it again.",
    },
  ],
})

/**
 * True when the stored state and the latest runs disagree, after a crash or a
 * blocked run. Running the validation again repairs it.
 */
const needsRerun = (
  state: number | null,
  eligible: boolean,
  otherStorePasses: boolean
) =>
  (state === STATE_VALIDATED && !eligible && !otherStorePasses) ||
  (state === STATE_EVALUATED && eligible)

/** Whether the latest finished run of another store passes (unexpired). */
async function otherStorePasses(
  deps: Pick<ValidationDeps, "store">,
  link_id: string,
  store_id: string | null
): Promise<boolean> {
  const runs = await deps.store.latestFinishedRunsByStore(link_id)
  return runs.some(
    (r) =>
      r.store_id !== null &&
      r.store_id !== store_id &&
      PASSING.includes(r.effective_status)
  )
}

export type RunOutcome = {
  run: ValidationRunRow
  /** The run passed and has a store: the link is eligible for that store. */
  eligible: boolean
  /** The run passed; a run without a store can pass and still be eligible for none. */
  passed: boolean
  /** Why the run decided nothing, else null. */
  reason: ChangedReason | null
  transition: { from: number; to: number } | null
  lifecycle_state: number | null
  rerun_required: boolean
}

/**
 * Validates a link for a store (section 7.2). Without `store_id` the run uses
 * the PROMPT-006 inputs and is eligible for no store; the admin route always
 * passes one.
 */
export async function runValidation(
  deps: ValidationDeps,
  link_id: string,
  actor: LifecycleActor,
  store_id: string | null = null
): Promise<RunOutcome> {
  const key = validationLockKey(link_id)
  const owner = randomUUID()
  const lease = async () => {
    try {
      await deps.lock.acquire(key, owner, SYNC_LOCK_TTL_SECONDS)
    } catch (e) {
      throw e instanceof LockContentionError
        ? new ValidationError(
            "validation_in_progress",
            423,
            "another validation of this link is in progress"
          )
        : new ValidationError(
            "lock_unavailable",
            503,
            "the validation lock could not be taken"
          )
    }
  }
  await lease()
  try {
    return await lockedRun(deps, link_id, actor, lease, store_id)
  } finally {
    // A lock that cannot be released expires on its own.
    await deps.lock.release(key, owner).catch(() => undefined)
  }
}

async function lockedRun(
  deps: ValidationDeps,
  link_id: string,
  actor: LifecycleActor,
  renewLease: () => Promise<void>,
  store_id: string | null
): Promise<RunOutcome> {
  const link = await deps.source.findLink(link_id)
  if (!link) throw linkNotFound()
  // An unknown store is 404, one failing its setup check 409 (section 7.2).
  const store: StoreContext | null = store_id
    ? await deps.stores.forRun(store_id)
    : null
  const state = await deps.lifecycle.currentState(link_id)
  // States 6 and 7 can be validated for a store added later (section 7.2);
  // such a run needs a store and never moves the lifecycle state.
  const launched = state === STATE_APPROVED || state === STATE_PUBLISHED
  if (
    !(state === STATE_EVALUATED || state === STATE_VALIDATED || launched) ||
    (launched && !store) ||
    !link.product_id
  )
    throw new ValidationError(
      "gate_not_met",
      409,
      `only a link in state 4 or 5, or in 6 or 7 with a store, can be validated; this one is in state ${state ?? "none"}`
    )
  const product_id = link.product_id

  const started = await deps.store.startRun({
    link_id,
    product_id,
    store_id: store?.id ?? null,
    rule_version: VALIDATION_RULES_VERSION,
  })

  const raw = await deps.source.load(link_id, store)
  if (!raw) throw linkNotFound()
  const images = await imageFacts(deps, raw)
  // Image checks can be slow; nobody else may have started in between.
  await renewLease()
  const inputs = buildInputs(raw, images)
  const evaluated = evaluate(inputs)

  // The image facts are reused: another image URL changes the hash anyway.
  const again = await deps.source.load(link_id, store)
  const input_hash = inputHash(inputs)
  // The state was read before the run; somebody may have moved the link since.
  const state_now = await deps.lifecycle.currentState(link_id)
  const changed: ChangedReason | null =
    !again || inputHash(buildInputs(again, images)) !== input_hash
      ? "inputs_changed"
      : state_now !== state
        ? "state_changed"
        : null
  const { status, results } = changed ? changedDuringRun(changed) : evaluated

  const run = await deps.store.finishRun(started.id, {
    status,
    results,
    input_hash,
    dependencies: buildDependencies(inputs),
  })

  const passed = PASSING.includes(status)
  const eligible = store !== null && passed
  const to =
    changed || !store || launched
      ? null
      : state === STATE_EVALUATED && eligible
        ? STATE_VALIDATED
        : state === STATE_VALIDATED &&
            !eligible &&
            !(await otherStorePasses(deps, link_id, store.id))
          ? STATE_CANDIDATE
          : null
  if (to !== null)
    await deps.lifecycle.recordTransition({
      link_id,
      product_id,
      from: state,
      to,
      actor,
      evidence_ref: run.id,
      rule_version: VALIDATION_RULES_VERSION,
    })
  return {
    run,
    eligible,
    passed,
    reason: changed,
    transition: to === null ? null : { from: state, to },
    lifecycle_state: to ?? state_now,
    rerun_required: changed !== null,
  }
}

/**
 * The checker answers in input order, and its `url` is cleaned for storage,
 * so facts are matched by position. No answer is `not_checked`, never `ok`.
 */
async function imageFacts(
  deps: ValidationDeps,
  raw: RawValidation
): Promise<ImageFact[]> {
  const urls = imageUrls(raw)
  const facts = await deps.checkImages(urls)
  return urls.map((url, n) => facts[n] ?? notChecked(url))
}

export const notChecked = (url: string): ImageFact => ({
  url,
  kind: "remote",
  outcome: "not_checked",
  format: null,
  width: null,
  height: null,
  bytes: null,
  checked_at: null,
})

export type IneligibleReason =
  | "no_finished_run"
  /** Research has not evaluated the link, or it was moved back. */
  | "state_below_evaluated"
  | `run_${Exclude<ValidationStatus, "passed" | "passed_with_warnings">}`
  /** Eligibility exists per store only (section 7.2). */
  | "store_required"
  | DependencyChange

/**
 * Compares the latest finished run of the link and store with the data as it
 * is now. Reading never writes: expiring the run is the expiry task's job.
 * Without a store nothing is eligible (`store_required`); the content to
 * attest, attestations and costs are the same for every store.
 */
export async function readEligibility(
  deps: ValidationDeps,
  link_id: string,
  store_id: string | null = null
) {
  const store = store_id ? await deps.stores.find(store_id) : null
  if (store_id && !store)
    throw new ValidationError("store_not_found", 404, "store not found")
  // The run is read first: data that changes meanwhile can only make an
  // eligible run look ineligible, never the other way round.
  const run = await deps.store.latestFinishedRun(link_id, store?.id ?? null)
  const raw = await deps.source.load(link_id, store)
  if (!raw) throw linkNotFound()
  const lifecycle_state = await deps.lifecycle.currentState(link_id)
  const inputs = buildInputs(raw, [])
  const current = new Set(
    currentAttestations(raw.attestations, inputs.catalogue_hash)
  )

  const reasons: IneligibleReason[] = []
  if (!store) reasons.push("store_required")
  if (!run) reasons.push("no_finished_run")
  else if (!PASSING.includes(run.effective_status))
    reasons.push(`run_${run.effective_status}` as IneligibleReason)
  else
    // Storage refuses a passing run without complete dependencies.
    reasons.push(
      ...dependencyChanges(
        run.dependencies as ValidationDependencies,
        buildDependencies(inputs)
      )
    )
  if (lifecycle_state === null || lifecycle_state < STATE_EVALUATED)
    reasons.push("state_below_evaluated")
  const eligible = reasons.length === 0
  const view = catalogueView(raw)
  return {
    link_id,
    store_id: store?.id ?? null,
    product_id: raw.link.product_id,
    lifecycle_state,
    latest_run: run,
    effective_status: run?.effective_status ?? null,
    eligible,
    reasons,
    rerun_required:
      !!store &&
      needsRerun(
        lifecycle_state,
        eligible,
        await otherStorePasses(deps, link_id, store.id)
      ),
    /** A pending cost alert warns; it does not expire a run. */
    warnings: raw.pending_cost_alert_ids.length ? ["pending_cost_alert"] : [],
    /** What an attestation with this hash is about. */
    catalogue: {
      hash: inputs.catalogue_hash,
      content: inputs.content,
      thumbnail: view.thumbnail,
      image_urls: imageUrls(raw),
      variants: inputs.variants,
      category_ids: inputs.category_ids,
      other_texts: inputs.other_texts,
      untranslated: inputs.untranslated,
    },
    attestations: [
      ...[...current].map((a) => ({ ...a, current: true })),
      ...raw.attestations
        .filter((a) => !current.has(a))
        .sort((a, b) => b.decided_at.getTime() - a.decided_at.getTime())
        .slice(0, OLDER_ATTESTATIONS)
        .map((a) => ({ ...a, current: false })),
    ],
    cost_inputs: raw.cost_inputs,
  }
}

/** Refuses a hash that is not the current one: the admin saw other content. */
export async function addAttestation(
  deps: ValidationDeps,
  input: {
    link_id: string
    kind: AttestationKind
    decision: AttestationDecision
    reason_code: string
    catalogue_hash: string
  },
  decided_by: string
): Promise<AttestationRow> {
  const raw = await deps.source.load(input.link_id)
  if (!raw) throw linkNotFound()
  if (buildInputs(raw, []).catalogue_hash !== input.catalogue_hash)
    throw new ValidationError(
      "catalogue_hash_outdated",
      409,
      "the product content changed; read it again before confirming"
    )
  return deps.store.addAttestation({ ...input, decided_by })
}

/** `link_id` null: a payment fee, which applies to every link. */
export async function addCostInput(
  deps: ValidationDeps,
  input: {
    link_id: string | null
    market: Market
    kind: CostInputKind
    value: string
  },
  entered_by: string
): Promise<CostInputRow> {
  if (input.link_id !== null && !(await deps.source.findLink(input.link_id)))
    throw linkNotFound()
  return deps.store.addCostInput({ ...input, entered_by })
}
