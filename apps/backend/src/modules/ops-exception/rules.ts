import { assertEventSafe } from "../../lib/ops/events"
import type {
  ExceptionKind,
  OpenExceptionInput,
} from "../../lib/ops/exception-port"
import { FinanceError as OpsExceptionErrorBase } from "../../lib/finance/errors"

/** Vocabulary of commerce-operations.md 4.6; the kind list mirrors exception-port.ts. */
export const EXCEPTION_KINDS = [
  "payment_uncertain",
  "supplier_submission_uncertain",
  "supplier_rejected",
  "no_eligible_supplier",
  "inventory_shortage",
  "price_changed",
  "shipment_delayed",
  "tracking_missing",
  "cancellation_conflict",
  "refund_failed",
  "reconciliation_discrepancy",
  "risk_review",
  "governance_denied",
  "budget_overrun",
  "operating_cycle_failed",
  "withdrawal",
] as const satisfies readonly ExceptionKind[]

// Compile-time check that the list covers every ExceptionKind.
type Missing = Exclude<ExceptionKind, (typeof EXCEPTION_KINDS)[number]>
const _complete: Missing extends never ? true : never = true
void _complete

export const EXCEPTION_SEVERITIES = [
  "low",
  "medium",
  "high",
  "critical",
] as const
export const EXCEPTION_STATUSES = [
  "open",
  "in_progress",
  "waiting_approval",
  "resolved",
  "dismissed",
] as const
export const EXCEPTION_ACTIONS = [
  "opened",
  "note",
  "retry",
  "escalated",
  "resolved",
  "dismissed",
  "reopened",
] as const
export const CLOSED_STATUSES = ["resolved", "dismissed"] as const

/** Why an admin resolved, dismissed or annotated: a fixed list, never free text. */
export const NOTE_CODES = [
  "investigated",
  "fixed_upstream",
  "corrected_in_ledger",
  "duplicate",
  "false_positive",
  "accepted_risk",
  "waiting_on_supplier",
  "waiting_on_customer",
  "needs_owner_decision",
] as const
export type NoteCode = (typeof NOTE_CODES)[number]

/**
 * Notes that state an outcome. An exception opened with
 * `approval_required: true` (for example `budget_overrun`) can only be
 * resolved, by a signed-in admin user, with one of these; it can never be
 * dismissed, and a system or agent actor can close nothing (SEC-0915-08).
 */
export const RESOLUTION_NOTE_CODES = [
  "investigated",
  "fixed_upstream",
  "corrected_in_ledger",
  "accepted_risk",
] as const satisfies readonly NoteCode[]

export type ExceptionKindT = (typeof EXCEPTION_KINDS)[number]
export type Severity = (typeof EXCEPTION_SEVERITIES)[number]
export type ExceptionStatus = (typeof EXCEPTION_STATUSES)[number]
export type Actor = { type: "admin" | "system" | "agent"; id: string }

export const DEFAULT_MAX_ATTEMPTS = 3
export const MAX_MAX_ATTEMPTS = 10

export class OpsExceptionError extends OpsExceptionErrorBase {
  constructor(code: string, status: 400 | 403 | 404 | 409, message: string) {
    super(code, status, message)
    this.name = "OpsExceptionError"
  }
}
const bad = (field: string) =>
  new OpsExceptionError("invalid_request", 400, `${field} is invalid`)

const ID = /^[A-Za-z0-9_:.-]{1,128}$/
const CODE = /^[a-z][a-z0-9_]{0,63}$/
const KEY = /^[A-Za-z0-9_:.\/-]{1,300}$/

const id = (v: unknown, field: string) => {
  if (typeof v !== "string" || !ID.test(v)) throw bad(field)
  return v
}
const code = (v: unknown, field: string) => {
  if (typeof v !== "string" || !CODE.test(v)) throw bad(field)
  return v
}
function oneOf<T extends string>(
  v: unknown,
  list: readonly T[],
  field: string
): T {
  if (typeof v !== "string" || !(list as readonly string[]).includes(v))
    throw bad(field)
  return v as T
}

export function checkActor(actor: unknown): Actor {
  const a = actor as Actor | undefined
  if (!a || typeof a !== "object") throw bad("actor")
  return {
    type: oneOf(a.type, ["admin", "system", "agent"] as const, "actor.type"),
    id: id(a.id, "actor.id"),
  }
}

/** Only a signed-in admin user decides (contract 2.2). */
export function requireAdmin(actor: unknown): Actor {
  const a = checkActor(actor)
  if (a.type !== "admin")
    throw new OpsExceptionError(
      "forbidden",
      403,
      "only an admin user can do this"
    )
  return a
}

export function checkNoteCode(v: unknown): NoteCode {
  return oneOf(v, NOTE_CODES, "note_code")
}

/** Evidence must be a small JSON object without personal data (contract 2.4 check). */
export function checkEvidence(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw bad("evidence")
  const text = JSON.stringify(v)
  if (text.length > 8000) throw bad("evidence")
  try {
    assertEventSafe({
      event_id: "check",
      type: "ac.ops_exception.check",
      version: 1,
      occurred_at: new Date(0).toISOString(),
      source: "ops_exception",
      store_id: null,
      correlation_id: "check",
      idempotency_key: "check",
      entity: {},
      payload: v as Record<string, unknown>,
    })
  } catch {
    throw new OpsExceptionError(
      "evidence_personal_data",
      400,
      "evidence must not contain personal data"
    )
  }
  return JSON.parse(text)
}

export function checkOpenInput(input: OpenExceptionInput) {
  if (!input || typeof input !== "object") throw bad("input")
  const max = input.max_attempts ?? DEFAULT_MAX_ATTEMPTS
  if (!Number.isSafeInteger(max) || max < 1 || max > MAX_MAX_ATTEMPTS)
    throw bad("max_attempts")
  if (typeof input.retry_eligible !== "boolean") throw bad("retry_eligible")
  if (typeof input.approval_required !== "boolean")
    throw bad("approval_required")
  if (typeof input.dedupe_key !== "string" || !KEY.test(input.dedupe_key))
    throw bad("dedupe_key")
  return {
    kind: oneOf(input.kind, EXCEPTION_KINDS, "kind"),
    severity: oneOf(input.severity, EXCEPTION_SEVERITIES, "severity"),
    store_id: id(input.store_id, "store_id"),
    order_id:
      input.order_id === undefined || input.order_id === null
        ? null
        : id(input.order_id, "order_id"),
    subject_type: code(input.subject_type, "subject_type"),
    subject_id: id(input.subject_id, "subject_id"),
    dedupe_key: input.dedupe_key,
    reason_code: code(input.reason_code, "reason_code"),
    evidence: checkEvidence(input.evidence),
    responsible_role: code(input.responsible_role, "responsible_role"),
    recommended_action: code(input.recommended_action, "recommended_action"),
    retry_eligible: input.retry_eligible,
    max_attempts: max,
    approval_required: input.approval_required,
  }
}

const NEXT: Record<Severity, Severity> = {
  low: "medium",
  medium: "high",
  high: "critical",
  critical: "critical",
}
/** Escalation raises the severity one step (critical stays critical). */
export const escalatedSeverity = (s: Severity): Severity => NEXT[s]
