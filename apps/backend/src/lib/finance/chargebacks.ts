import { netOfBig } from "./entries"
import type { LedgerEntry } from "./types"

/**
 * Chargebacks of a set of ledger entries (commerce-operations.md 4.7.1),
 * pure. Medusa holds no chargeback data, so the ledger is the source: a
 * `chargeback` entry is money out (negative), a `chargeback_reversal` (a won
 * dispute) is money back in (positive). Only confirmed entries count,
 * each at its net after corrections; an entry whose net is zero
 * (superseded) does not count. Estimated and pending entries, and entries
 * in another currency, are counted apart so a report can flag them.
 */
export type ChargebackTotals = {
  currency: string
  /** Sum of the money-out nets (zero or negative). */
  chargebacks_minor: bigint
  /** Sum of the reversal nets (zero or positive). */
  reversals_minor: bigint
  /** chargebacks_minor + reversals_minor. */
  net_minor: bigint
  /** Orders with at least one counted chargeback or reversal. */
  orders: number
  /** Chargeback entries not confirmed yet (not counted). */
  unconfirmed_entries: number
  /** Confirmed chargeback entries in another currency (not counted). */
  other_currency_entries: number
}

export function chargebackTotals(
  entries: readonly LedgerEntry[],
  currency: string
): ChargebackTotals {
  const out: ChargebackTotals = {
    currency,
    chargebacks_minor: 0n,
    reversals_minor: 0n,
    net_minor: 0n,
    orders: 0,
    unconfirmed_entries: 0,
    other_currency_entries: 0,
  }
  const orders = new Set<string>()
  for (const e of entries) {
    if (e.kind !== "chargeback" && e.kind !== "chargeback_reversal") continue
    if (e.status !== "confirmed") {
      out.unconfirmed_entries += 1
      continue
    }
    if (e.currency !== currency) {
      out.other_currency_entries += 1
      continue
    }
    const net = netOfBig(e, entries)
    if (net === 0n) continue
    if (e.kind === "chargeback") out.chargebacks_minor += net
    else out.reversals_minor += net
    orders.add(e.order_id ?? `entry:${e.id}`)
  }
  out.net_minor = out.chargebacks_minor + out.reversals_minor
  out.orders = orders.size
  return out
}
