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
import type { RawValidation, ValidationDeps } from "./ports"

/**
 * Validation service (product-lifecycle.md section 7.1): one run per link at
 * a time, eligibility, attestations and entered costs. It writes only the
 * `product_validation` module and lifecycle events; never a price, a
 * publication status or anything at a supplier.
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

export const validationLockKey = (link_id: string) =>
  `product-validation:${link_id}`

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

/**
 * The only result of a run whose inputs changed. The checks it made are about
 * data that no longer exists, so they are not stored; a missing check is
 * `blocked` (section 7.1).
 */
const changedDuringRun = (): {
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
      details: { reason: "inputs_changed" },
      message: "The product data changed during the run. Run it again.",
    },
  ],
})

/**
 * True when the stored state and the latest run disagree, after a crash or a
 * blocked run. Running the validation again repairs it.
 */
const needsRerun = (state: number | null, eligible: boolean) =>
  (state === STATE_VALIDATED && !eligible) ||
  (state === STATE_EVALUATED && eligible)

export type RunOutcome = {
  run: ValidationRunRow
  eligible: boolean
  /** Why the run decided nothing, else null. */
  reason: "inputs_changed" | null
  transition: { from: number; to: number } | null
  lifecycle_state: number
  rerun_required: boolean
}

export async function runValidation(
  deps: ValidationDeps,
  link_id: string,
  actor: LifecycleActor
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
    return await lockedRun(deps, link_id, actor, lease)
  } finally {
    // A lock that cannot be released expires on its own.
    await deps.lock.release(key, owner).catch(() => undefined)
  }
}

async function lockedRun(
  deps: ValidationDeps,
  link_id: string,
  actor: LifecycleActor,
  renewLease: () => Promise<void>
): Promise<RunOutcome> {
  const link = await deps.source.findLink(link_id)
  if (!link) throw linkNotFound()
  const state = await deps.lifecycle.currentState(link_id)
  if (
    (state !== STATE_EVALUATED && state !== STATE_VALIDATED) ||
    !link.product_id
  )
    throw new ValidationError(
      "gate_not_met",
      409,
      `only a link in state 4 or 5 can be validated; this one is in state ${state ?? "none"}`
    )
  const product_id = link.product_id

  const started = await deps.store.startRun({
    link_id,
    product_id,
    rule_version: VALIDATION_RULES_VERSION,
  })

  const raw = await deps.source.load(link_id)
  if (!raw) throw linkNotFound()
  const images = await imageFacts(deps, raw)
  // Image checks can be slow; nobody else may have started in between.
  await renewLease()
  const inputs = buildInputs(raw, images)
  const evaluated = evaluate(inputs)

  // The image facts are reused: another image URL changes the hash anyway.
  const again = await deps.source.load(link_id)
  const input_hash = inputHash(inputs)
  const changed = !again || inputHash(buildInputs(again, images)) !== input_hash
  const { status, results } = changed ? changedDuringRun() : evaluated

  const run = await deps.store.finishRun(started.id, {
    status,
    results,
    input_hash,
    dependencies: buildDependencies(inputs),
  })

  const eligible = PASSING.includes(status)
  const to = changed
    ? null
    : state === STATE_EVALUATED && eligible
      ? STATE_VALIDATED
      : state === STATE_VALIDATED && !eligible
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
    reason: changed ? "inputs_changed" : null,
    transition: to === null ? null : { from: state, to },
    lifecycle_state: to ?? state,
    rerun_required: changed,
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
  | `run_${Exclude<ValidationStatus, "passed" | "passed_with_warnings">}`
  | DependencyChange

/**
 * Compares the latest finished run with the data as it is now. Reading never
 * writes: expiring the run is the expiry task's job.
 */
export async function readEligibility(deps: ValidationDeps, link_id: string) {
  // The run is read first: data that changes meanwhile can only make an
  // eligible run look ineligible, never the other way round.
  const run = await deps.store.latestFinishedRun(link_id)
  const raw = await deps.source.load(link_id)
  if (!raw) throw linkNotFound()
  const lifecycle_state = await deps.lifecycle.currentState(link_id)
  const inputs = buildInputs(raw, [])
  const current = new Set(
    currentAttestations(raw.attestations, inputs.catalogue_hash)
  )

  const reasons: IneligibleReason[] = []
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
  const eligible = reasons.length === 0
  return {
    link_id,
    product_id: raw.link.product_id,
    lifecycle_state,
    latest_run: run,
    effective_status: run?.effective_status ?? null,
    eligible,
    reasons,
    rerun_required: needsRerun(lifecycle_state, eligible),
    /** A pending cost alert warns; it does not expire a run. */
    warnings: raw.pending_cost_alert_ids.length ? ["pending_cost_alert"] : [],
    /** What an attestation with this hash is about. */
    catalogue: {
      hash: inputs.catalogue_hash,
      content: inputs.content,
      image_urls: imageUrls(raw),
      variants: inputs.variants,
      category_ids: inputs.category_ids,
      other_texts: catalogueView(raw).other_texts,
    },
    attestations: raw.attestations.map((a) => ({
      ...a,
      current: current.has(a),
    })),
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
