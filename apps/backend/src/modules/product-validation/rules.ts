import { CHECKS, type CheckId } from "../../lib/validation/checks"
import {
  ATTESTATION_KINDS,
  COST_INPUT_KINDS,
  MARKETS,
  type CheckResult,
  type CostInputKind,
  type ValidationStatus,
} from "../../lib/validation/types"
import { ProductValidationError } from "./errors"

/** Pure input checks and helpers of the storage module (no database). */

export const ID = /^[A-Za-z0-9_-]{1,128}$/
export const CODE = /^[a-z0-9_]{1,64}$/
const TEXT_MAX = 256
const HASH_MAX = 128
/** Largest check result count a run can hold (catalogue size). */
const RESULTS_MAX = Object.keys(CHECKS).length
const VALUE = /^(0|[1-9][0-9]{0,11})$/
const BP_MAX = 10000

export const FINISH_STATUSES = [
  "passed",
  "passed_with_warnings",
  "failed",
  "blocked",
  "requires_owner_approval",
] as const
export type FinishStatus = (typeof FINISH_STATUSES)[number]

const EVIDENCE = [
  "verified",
  "supplier_reported",
  "estimated",
  "assumed",
  "unknown",
  "ai_suggested",
] as const

export const bad = (message: string) =>
  new ProductValidationError("invalid_request", 400, message)

export function requireId(v: unknown, name: string): string {
  if (typeof v !== "string" || !ID.test(v)) throw bad(`${name} is invalid`)
  return v
}
export function optionalId(v: unknown, name: string): string | null {
  return v === undefined || v === null ? null : requireId(v, name)
}
export function requireText(v: unknown, name: string, max = TEXT_MAX): string {
  if (typeof v !== "string" || v.length === 0 || v.length > max)
    throw bad(`${name} is invalid`)
  return v
}
export function requireCode(v: unknown, name: string): string {
  if (typeof v !== "string" || !CODE.test(v)) throw bad(`${name} is invalid`)
  return v
}
export function requireOneOf<T extends string>(
  v: unknown,
  allowed: readonly T[],
  name: string
): T {
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v))
    throw bad(`${name} is invalid`)
  return v as T
}
export function requireJsonObject(
  v: unknown,
  name: string
): Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v))
    throw bad(`${name} is invalid`)
  try {
    JSON.stringify(v)
  } catch {
    throw bad(`${name} is invalid`)
  }
  return v as Record<string, unknown>
}

/** A run with `expired_at` reads as `expired` (section 7.1). */
export function effectiveStatus(run: {
  status: Exclude<ValidationStatus, "expired">
  expired_at: Date | null
}): ValidationStatus {
  return run.expired_at ? "expired" : run.status
}

/** A non-negative integer string of at most 12 digits, without leading zeros. */
export function checkCostValue(kind: CostInputKind, value: unknown): string {
  if (typeof value !== "string" || !VALUE.test(value))
    throw bad(
      "value must be a non-negative integer string of at most 12 digits"
    )
  if (kind === "payment_fee_bp" && Number(value) > BP_MAX)
    throw bad("payment_fee_bp must be at most 10000")
  return value
}

export type CostInputRequest = {
  link_id?: string | null
  market: (typeof MARKETS)[number]
  kind: CostInputKind
  value: string
  entered_by: string
}

/** Shipping needs a link; payment fees must not have one. */
export function checkCostInput(input: CostInputRequest) {
  const kind = requireOneOf(input?.kind, COST_INPUT_KINDS, "kind")
  const market = requireOneOf(input.market, MARKETS, "market")
  const link_id = optionalId(input.link_id, "link_id")
  if (kind === "shipping_cost_minor" && link_id === null)
    throw bad("shipping_cost_minor needs a link_id")
  if (kind !== "shipping_cost_minor" && link_id !== null)
    throw bad(`${kind} must not have a link_id`)
  return {
    link_id,
    market,
    kind,
    value: checkCostValue(kind, input.value),
    entered_by: requireId(input.entered_by, "entered_by"),
  }
}

export function checkAttestation(input: {
  link_id: string
  kind: string
  decision: string
  reason_code: string
  catalogue_hash: string
  decided_by: string
}) {
  return {
    link_id: requireId(input?.link_id, "link_id"),
    kind: requireOneOf(input.kind, ATTESTATION_KINDS, "kind"),
    decision: requireOneOf(
      input.decision,
      ["confirmed", "rejected"] as const,
      "decision"
    ),
    reason_code: requireCode(input.reason_code, "reason_code"),
    catalogue_hash: requireText(
      input.catalogue_hash,
      "catalogue_hash",
      HASH_MAX
    ),
    decided_by: requireId(input.decided_by, "decided_by"),
  }
}

export type FinishInput = {
  status: FinishStatus
  input_hash: string
  dependencies: Record<string, unknown>
  results: CheckResult[]
}

/** Checks a finish request before any row is read or written. */
export function checkFinishInput(input: FinishInput) {
  const status = requireOneOf(input?.status, FINISH_STATUSES, "status")
  const input_hash = requireText(input.input_hash, "input_hash", HASH_MAX)
  const dependencies = requireJsonObject(input.dependencies, "dependencies")
  if (
    !Array.isArray(input.results) ||
    input.results.length === 0 ||
    input.results.length > RESULTS_MAX
  )
    throw bad("results is invalid")
  const seen = new Set<string>()
  const results = input.results.map((r) => {
    const check_id = r?.check_id as CheckId
    const known = Object.prototype.hasOwnProperty.call(CHECKS, check_id)
      ? CHECKS[check_id]
      : undefined
    if (!known) throw bad("check_id is unknown")
    if (seen.has(check_id))
      throw new ProductValidationError(
        "duplicate_check",
        400,
        `check ${check_id} appears more than once`
      )
    seen.add(check_id)
    if (r.stage !== known.stage || r.mandatory !== known.mandatory)
      throw bad(`${check_id} does not match the check catalogue`)
    return {
      check_id,
      stage: known.stage as number,
      mandatory: known.mandatory as boolean,
      status: requireOneOf(r.status, FINISH_STATUSES, "result status"),
      evidence: requireOneOf(r.evidence, EVIDENCE, "evidence"),
      details: requireJsonObject(r.details, "details"),
      message: requireText(r.message, "message", 1000),
    }
  })
  checkStatusSupported(status, results)
  return { status, input_hash, dependencies, results }
}

const PASSING = ["passed", "passed_with_warnings"]

const unsupported = (message: string) =>
  new ProductValidationError("status_not_supported_by_results", 400, message)

/**
 * Storage fails closed: a run that reads as eligible must carry a complete,
 * passing, non-AI result set. The status itself is computed in
 * lib/validation/rules; this only refuses a combination that cannot be true.
 * Failed, blocked and owner-approval runs may carry partial results.
 */
function checkStatusSupported(
  status: FinishStatus,
  results: {
    check_id: string
    mandatory: boolean
    status: string
    evidence: string
  }[]
) {
  for (const r of results)
    if (
      r.mandatory &&
      PASSING.includes(r.status) &&
      r.evidence === "ai_suggested"
    )
      throw unsupported(`${r.check_id} cannot pass on ai_suggested evidence`)
  if (!PASSING.includes(status)) return
  const byId = new Map(results.map((r) => [r.check_id, r]))
  for (const [check_id, c] of Object.entries(CHECKS)) {
    const r = byId.get(check_id)
    if (!r) throw unsupported(`${check_id} has no result`)
    if (c.mandatory && !PASSING.includes(r.status))
      throw unsupported(`${check_id} is ${r.status}`)
  }
  if (status === "passed") {
    const warned = results.find((r) => r.status === "passed_with_warnings")
    if (warned)
      throw unsupported(
        `${warned.check_id} has warnings, so the run is not passed`
      )
  }
}
