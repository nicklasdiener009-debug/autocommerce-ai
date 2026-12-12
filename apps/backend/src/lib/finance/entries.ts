import { assertCurrency, assertMinor } from "../ops/money"
import { bigSum, toSafe } from "./bigsum"
import { FinanceError, bad } from "./errors"
import {
  ENTRY_KINDS,
  ENTRY_SOURCES,
  ENTRY_STATUSES,
  type EntryKind,
  type EntrySource,
  type EntryStatus,
  type LedgerEntry,
} from "./types"

/** What a caller passes to record one entry. Corrections use `CorrectionInput`. */
export type EntryInput = {
  store_id: string
  order_id?: string | null
  supplier_order_id?: string | null
  refund_request_id?: string | null
  kind: Exclude<EntryKind, "correction">
  amount_minor: number
  currency: string
  status: EntryStatus
  source: EntrySource
  source_ref: string
  idempotency_key: string
  occurred_at: Date | string
  recorded_by: string
}

export type CorrectionInput = {
  store_id: string
  corrects_entry_id: string
  /** Signed delta added to the corrected entry's net amount. */
  amount_minor: number
  currency: string
  source: EntrySource
  source_ref: string
  idempotency_key: string
  occurred_at: Date | string
  recorded_by: string
}

export type ProgressInput = {
  store_id: string
  entry_id: string
  status: EntryStatus
  /** The amount of the new entry (signed). */
  amount_minor: number
  source: EntrySource
  source_ref: string
  idempotency_key: string
  occurred_at: Date | string
  recorded_by: string
}

const ID = /^[A-Za-z0-9_:.-]{1,128}$/
const KEY = /^[A-Za-z0-9_:.\/-]{1,320}$/

export function requireId(value: unknown, field: string): string {
  if (typeof value !== "string" || !ID.test(value))
    throw bad("invalid_request", `${field} is required`)
  return value
}
export function optionalId(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  return requireId(value, field)
}
export function requireKey(value: unknown, field: string): string {
  if (typeof value !== "string" || !KEY.test(value))
    throw bad("invalid_request", `${field} is invalid`)
  return value
}
function oneOf<T extends string>(
  value: unknown,
  list: readonly T[],
  field: string
): T {
  if (typeof value !== "string" || !(list as readonly string[]).includes(value))
    throw bad("invalid_request", `${field} is invalid`)
  return value as T
}
function amount(value: unknown): number {
  if (typeof value !== "number")
    throw bad("invalid_money", "amount_minor must be an integer")
  try {
    return assertMinor(value)
  } catch {
    throw bad("invalid_money", "amount_minor must be a safe integer")
  }
}
function currency(value: unknown): string {
  try {
    return assertCurrency(String(value))
  } catch {
    throw bad("invalid_currency", "currency must be ISO 4217 lowercase")
  }
}
export function toDate(value: unknown, field: string): Date {
  const d = value instanceof Date ? value : new Date(String(value))
  if (value === undefined || value === null || Number.isNaN(d.getTime()))
    throw bad("invalid_request", `${field} must be an ISO date`)
  return d
}

/**
 * Direction per kind (money in positive, money out negative). `0` = either
 * direction, but never zero (an adjustment that changes nothing is refused).
 * A chargeback is money out; a won dispute is a chargeback reversal, booked
 * as a positive `chargeback` entry (commerce-operations.md 4.7.1).
 */
export const KIND_SIGN: Record<Exclude<EntryKind, "correction">, 1 | -1 | 0> = {
  customer_capture_ref: 1,
  customer_refund_ref: -1,
  payment_fee: -1,
  supplier_cost: -1,
  supplier_shipping: -1,
  supplier_refund: 1,
  chargeback: 0,
  adjustment: 0,
}

/** Validated, normalised fields of a new non-correction entry. */
export function checkEntryInput(input: EntryInput) {
  if (!input || typeof input !== "object")
    throw bad("invalid_request", "entry is required")
  const kind = oneOf(
    input.kind,
    ENTRY_KINDS.filter((k) => k !== "correction"),
    "kind"
  )
  const amount_minor = amount(input.amount_minor)
  const sign = KIND_SIGN[kind]
  if (
    sign === 0
      ? amount_minor === 0
      : amount_minor !== 0 && Math.sign(amount_minor) !== sign
  )
    throw bad(
      "invalid_direction",
      sign === 0
        ? `${kind === "chargeback" ? "a chargeback" : "an adjustment"} must not be zero`
        : `${kind} must be ${sign > 0 ? "money in (positive)" : "money out (negative)"}`
    )
  return {
    store_id: requireId(input.store_id, "store_id"),
    order_id: optionalId(input.order_id, "order_id"),
    supplier_order_id: optionalId(input.supplier_order_id, "supplier_order_id"),
    refund_request_id: optionalId(input.refund_request_id, "refund_request_id"),
    kind: kind as EntryKind,
    amount_minor,
    currency: currency(input.currency),
    status: oneOf(input.status, ENTRY_STATUSES, "status"),
    source: oneOf(input.source, ENTRY_SOURCES, "source"),
    source_ref: requireKey(input.source_ref, "source_ref"),
    idempotency_key: requireKey(input.idempotency_key, "idempotency_key"),
    corrects_entry_id: null as string | null,
    occurred_at: toDate(input.occurred_at, "occurred_at"),
    recorded_by: requireId(input.recorded_by, "recorded_by"),
  }
}
export type CheckedEntry = ReturnType<typeof checkEntryInput>

/** Net amount of an entry as BigInt: its own amount plus every correction pointing at it. Never fails. */
export function netOfBig(
  target: LedgerEntry,
  entries: readonly LedgerEntry[]
): bigint {
  return bigSum([
    target.amount_minor,
    ...entries
      .filter(
        (e) => e.kind === "correction" && e.corrects_entry_id === target.id
      )
      .map((e) => e.amount_minor),
  ])
}

/** Net amount as a safe integer, for write checks; 409 when out of range. */
export function netOf(
  target: LedgerEntry,
  entries: readonly LedgerEntry[]
): number {
  const net = toSafe(netOfBig(target, entries))
  if (net === null) throw outOfRange()
  return net
}

const outOfRange = () =>
  new FinanceError(
    "amount_out_of_range",
    409,
    "the corrected amount would leave the safe integer range"
  )

/**
 * A correction of `target`, given the corrections already stored for it.
 * Same store (the caller answers 404 otherwise) and same currency; a
 * correction of a correction is refused (point at the original); the delta is
 * not zero and the corrected net may reach zero but never change direction.
 * The correction inherits the target's scope and status, so totals count it
 * where the target counts. An entry whose net is already zero (superseded)
 * cannot be revived.
 */
export function checkCorrection(
  target: LedgerEntry,
  existing: readonly LedgerEntry[],
  input: CorrectionInput
): CheckedEntry {
  if (!input || typeof input !== "object")
    throw bad("invalid_request", "correction is required")
  const store_id = requireId(input.store_id, "store_id")
  requireId(input.corrects_entry_id, "corrects_entry_id")
  if (target.store_id !== store_id || target.id !== input.corrects_entry_id)
    throw new FinanceError("entry_not_found", 404, "corrected entry not found")
  if (target.kind === "correction")
    throw new FinanceError(
      "correction_of_correction",
      409,
      "correct the original entry, not a correction"
    )
  const delta = amount(input.amount_minor)
  if (delta === 0)
    throw bad("invalid_money", "a correction must change the amount")
  if (currency(input.currency) !== target.currency)
    throw new FinanceError(
      "currency_mismatch",
      409,
      "a correction uses the corrected entry's currency"
    )
  if (target.amount_minor === 0)
    throw new FinanceError(
      "correction_flips_sign",
      409,
      "a zero entry cannot be corrected"
    )
  const current = netOf(target, existing)
  // A superseded entry (net already zero, e.g. an estimate replaced by a
  // confirmed successor) stays at zero: record a new entry instead.
  if (current === 0)
    throw new FinanceError(
      "entry_superseded",
      409,
      "this entry no longer counts; record a new entry instead of reviving it"
    )
  const next = toSafe(bigSum([current, delta]))
  if (next === null) throw outOfRange()
  if (
    Math.sign(next) !== 0 &&
    Math.sign(next) !== Math.sign(target.amount_minor)
  )
    throw new FinanceError(
      "correction_flips_sign",
      409,
      "a correction may bring an entry to zero but not reverse its direction"
    )
  return {
    store_id,
    order_id: target.order_id,
    supplier_order_id: target.supplier_order_id,
    refund_request_id: target.refund_request_id,
    kind: "correction" as EntryKind,
    amount_minor: delta,
    currency: target.currency,
    status: target.status,
    source: oneOf(input.source, ENTRY_SOURCES, "source"),
    source_ref: requireKey(input.source_ref, "source_ref"),
    idempotency_key: requireKey(input.idempotency_key, "idempotency_key"),
    corrects_entry_id: target.id,
    occurred_at: toDate(input.occurred_at, "occurred_at"),
    recorded_by: requireId(input.recorded_by, "recorded_by"),
  }
}

const RANK: Record<EntryStatus, number> = {
  estimated: 0,
  pending: 1,
  confirmed: 2,
}

/**
 * Status progression by new entries only: a new entry of the same kind and
 * scope with a later status, plus a correction that brings the old entry's
 * net to zero. Returns both, in insert order.
 */
export function checkProgression(
  target: LedgerEntry,
  existing: readonly LedgerEntry[],
  input: ProgressInput
): { entry: CheckedEntry; correction: CheckedEntry } {
  if (!input || typeof input !== "object")
    throw bad("invalid_request", "progression is required")
  const store_id = requireId(input.store_id, "store_id")
  if (target.store_id !== store_id || target.id !== input.entry_id)
    throw new FinanceError("entry_not_found", 404, "entry not found")
  if (target.kind === "correction")
    throw new FinanceError(
      "correction_of_correction",
      409,
      "a correction has no status of its own"
    )
  const status = oneOf(input.status, ENTRY_STATUSES, "status")
  if (RANK[status] <= RANK[target.status])
    throw new FinanceError(
      "status_not_later",
      409,
      "status may only move forward"
    )
  const net = netOf(target, existing)
  if (net === 0)
    throw new FinanceError(
      "already_superseded",
      409,
      "this entry no longer counts"
    )
  const key = requireKey(input.idempotency_key, "idempotency_key")
  if (key.length > 180)
    throw bad("invalid_request", "idempotency_key is invalid")
  const entry = checkEntryInput({
    store_id,
    order_id: target.order_id,
    supplier_order_id: target.supplier_order_id,
    refund_request_id: target.refund_request_id,
    kind: target.kind,
    amount_minor: input.amount_minor,
    currency: target.currency,
    status,
    source: input.source,
    source_ref: input.source_ref,
    idempotency_key: key,
    occurred_at: input.occurred_at,
    recorded_by: input.recorded_by,
  })
  const correction = checkCorrection(target, existing, {
    store_id,
    corrects_entry_id: target.id,
    amount_minor: -net,
    currency: target.currency,
    source: entry.source,
    source_ref: entry.source_ref,
    idempotency_key: `${key}:supersede`,
    occurred_at: entry.occurred_at,
    recorded_by: entry.recorded_by,
  })
  return { entry, correction }
}

/** True when a stored row matches a repeated request with the same key. */
export function sameEntry(stored: LedgerEntry, wanted: CheckedEntry): boolean {
  return (
    stored.store_id === wanted.store_id &&
    stored.order_id === wanted.order_id &&
    stored.supplier_order_id === wanted.supplier_order_id &&
    stored.refund_request_id === wanted.refund_request_id &&
    stored.kind === wanted.kind &&
    stored.amount_minor === wanted.amount_minor &&
    stored.currency === wanted.currency &&
    stored.status === wanted.status &&
    stored.source === wanted.source &&
    stored.source_ref === wanted.source_ref &&
    stored.corrects_entry_id === wanted.corrects_entry_id
  )
}
