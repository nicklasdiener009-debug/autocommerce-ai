import { EXCEPTION_KINDS } from "../../modules/ops-exception/rules"
import { DEFAULT_RULES } from "./rules"

/**
 * B179-04: every ops alert type has an owner-visible destination and a runbook
 * entry in docs/operations/alert-runbooks.md (heading `## <key>`).
 * Destinations: `banner` (admin control centre), `owner_email` (SEV1/SEV2 mail),
 * `exception_queue` (admin ops-exception queue + daily digest).
 */
export type AlertDestination = "banner" | "owner_email" | "exception_queue"

export type RunbookEntry = {
  destinations: AlertDestination[]
  /** Doc path relative to the repo root; the entry heading is `## <key>`. */
  doc: string
}

const DOC = "docs/operations/alert-runbooks.md"
const entry = (...destinations: AlertDestination[]): RunbookEntry => ({
  destinations,
  doc: DOC,
})

/** Named launch alerts (payment mismatch, paid-no-order, stock, webhook, refund, supplier cancel). */
export const NAMED_ALERTS = [
  "payment_mismatch",
  "paid_no_order",
  "stock_exception",
  "webhook_dead_letter",
  "refund_read_fail",
  "supplier_cancel",
] as const

const NAMED: Record<(typeof NAMED_ALERTS)[number], RunbookEntry> = {
  payment_mismatch: entry("owner_email", "banner"),
  paid_no_order: entry("owner_email", "banner"),
  stock_exception: entry("exception_queue", "banner"),
  webhook_dead_letter: entry("owner_email"),
  refund_read_fail: entry("exception_queue", "owner_email"),
  supplier_cancel: entry("exception_queue"),
}

export function runbookKeys(): string[] {
  return [
    ...DEFAULT_RULES.map((r) => `rule:${r.id}`),
    ...EXCEPTION_KINDS.map((k) => `exception:${k}`),
    ...NAMED_ALERTS.map((n) => `named:${n}`),
  ]
}

export function runbookFor(key: string): RunbookEntry | undefined {
  if (key.startsWith("named:")) {
    return NAMED[key.slice(6) as (typeof NAMED_ALERTS)[number]]
  }
  if (key.startsWith("rule:")) return entry("banner", "owner_email")
  if (key.startsWith("exception:")) return entry("exception_queue")
  return undefined
}
