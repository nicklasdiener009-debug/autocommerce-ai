import { ENTRY_KINDS, type EntryKind } from "../../lib/analytics/types"
import { MARKETS, type Market } from "../../lib/validation/types"
import { CommerceAnalyticsError } from "./errors"

/** Pure input checks of the storage module (no database). */

/** Where an entered value comes from; a fixed list, never free text. */
export const SOURCE_NOTE_CODES = [
  "invoice",
  "stripe_dashboard",
  "carrier_invoice",
  "estimate",
  "correction",
] as const
export type SourceNoteCode = (typeof SOURCE_NOTE_CODES)[number]

/** Keys a report body must not contain at any depth (section 8.1). */
export const REPORT_IDENTIFIER_KEYS = [
  "order_id",
  "cart_id",
  "customer_id",
  "email",
  "line_id",
] as const

const ID = /^[A-Za-z0-9_-]{1,128}$/
const VALUE = /^(0|[1-9][0-9]{0,11})$/
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_TIME =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/
/** Largest stored report body, as JSON text. */
export const REPORT_BODY_MAX_BYTES = 1024 * 1024

export const invalid = (message: string) =>
  new CommerceAnalyticsError("invalid_data", 400, message)

export function requireId(v: unknown, name: string): string {
  if (typeof v !== "string" || !ID.test(v)) throw invalid(`${name} is invalid`)
  return v
}
export function optionalId(v: unknown, name: string): string | null {
  return v === undefined || v === null ? null : requireId(v, name)
}
export function requireOneOf<T extends string>(
  v: unknown,
  allowed: readonly T[],
  name: string
): T {
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v))
    throw invalid(`${name} is invalid`)
  return v as T
}

/** A real calendar date written `YYYY-MM-DD`. */
export function requireDay(v: unknown, name: string): string {
  const m = typeof v === "string" ? DAY.exec(v) : null
  if (!m) throw invalid(`${name} must be a date YYYY-MM-DD`)
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const t = new Date(Date.UTC(y, mo - 1, d))
  if (
    t.getUTCFullYear() !== y ||
    t.getUTCMonth() !== mo - 1 ||
    t.getUTCDate() !== d
  )
    throw invalid(`${name} must be a date YYYY-MM-DD`)
  return v as string
}

/** A valid `Date`, or an ISO 8601 date or date-time string. */
export function requireTime(v: unknown, name: string): Date {
  let t: Date | null = null
  if (v instanceof Date) t = new Date(v.getTime())
  else if (typeof v === "string" && ISO_TIME.test(v)) {
    if (v.length === 10) requireDay(v, name)
    t = new Date(v)
  }
  if (!t || Number.isNaN(t.getTime())) throw invalid(`${name} is invalid`)
  return t
}

export type EntryRequest = {
  kind: EntryKind
  store_id?: string | null
  order_id?: string | null
  order_line_id?: string | null
  value: string
  source_note_code: SourceNoteCode
  entered_by: string
}

/**
 * Checks an entry. Amounts are non-negative integer strings of at most 12
 * digits without leading zeros; `refunds_checked_until` is a date and
 * belongs to a store, not a line; `refund_minor` belongs to an order line.
 */
export function checkEntry(input: EntryRequest) {
  if (input === null || typeof input !== "object")
    throw invalid("entry is invalid")
  const kind = requireOneOf(input.kind, ENTRY_KINDS, "kind")
  const store_id = optionalId(input.store_id, "store_id")
  const order_id = optionalId(input.order_id, "order_id")
  const order_line_id = optionalId(input.order_line_id, "order_line_id")
  let value: string
  if (kind === "refunds_checked_until") {
    value = requireDay(input.value, "value")
    if (store_id === null)
      throw invalid("refunds_checked_until needs a store_id")
    if (order_id !== null || order_line_id !== null)
      throw invalid("refunds_checked_until must not have an order or line")
  } else {
    if (typeof input.value !== "string" || !VALUE.test(input.value))
      throw invalid(
        "value must be a non-negative integer string of at most 12 digits"
      )
    value = input.value
    if (kind === "refund_minor" && order_line_id === null)
      throw invalid("refund_minor needs an order_line_id")
  }
  return {
    kind,
    store_id,
    order_id,
    order_line_id,
    value,
    source_note_code: requireOneOf(
      input.source_note_code,
      SOURCE_NOTE_CODES,
      "source_note_code"
    ),
    entered_by: requireId(input.entered_by, "entered_by"),
  }
}

/**
 * The first forbidden identifier key found at any depth (objects and
 * arrays), compared case-insensitively, or null.
 */
export function findIdentifierKey(value: unknown): string | null {
  const forbidden = new Set<string>(REPORT_IDENTIFIER_KEYS)
  const stack: unknown[] = [value]
  while (stack.length) {
    const v = stack.pop()
    if (Array.isArray(v)) stack.push(...v)
    else if (v !== null && typeof v === "object")
      for (const [k, child] of Object.entries(v)) {
        if (forbidden.has(k.toLowerCase())) return k
        stack.push(child)
      }
  }
  return null
}

export type ReportRequest = {
  store_id: string
  market: Market
  period_from: Date | string
  period_to: Date | string
  rule_version: string
  body: Record<string, unknown>
}

/** Checks a report; the body is returned as it will be stored (plain JSON). */
export function checkReport(input: ReportRequest) {
  if (input === null || typeof input !== "object")
    throw invalid("report is invalid")
  const store_id = requireId(input.store_id, "store_id")
  const market = requireOneOf(input.market, MARKETS, "market")
  const period_from = requireTime(input.period_from, "period_from")
  const period_to = requireTime(input.period_to, "period_to")
  if (period_from.getTime() > period_to.getTime())
    throw invalid("period_from must not be after period_to")
  const rule_version = requireId(input.rule_version, "rule_version")
  const raw = input.body
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    throw invalid("body must be an object")
  let text: string
  try {
    text = JSON.stringify(raw)
  } catch {
    throw invalid("body is not JSON")
  }
  if (Buffer.byteLength(text, "utf8") > REPORT_BODY_MAX_BYTES)
    throw invalid("body is too large")
  const body = JSON.parse(text) as Record<string, unknown>
  const key = findIdentifierKey(body)
  if (key !== null)
    throw new CommerceAnalyticsError(
      "report_contains_identifier",
      400,
      `report body must not contain the key ${key.toLowerCase()}`
    )
  return { store_id, market, period_from, period_to, rule_version, body }
}
