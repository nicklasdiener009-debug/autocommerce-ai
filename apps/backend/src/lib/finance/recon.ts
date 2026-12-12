import { createHash } from "node:crypto"
import { bigSum, toSafe } from "./bigsum"
import { netOfBig } from "./entries"
import type {
  AcceptedSupplierOrder,
  Discrepancy,
  LedgerEntry,
  MedusaPaymentFacts,
} from "./types"

/**
 * Reconciliation rules `recon-v1` (commerce-operations.md 4.7 and 4.7.1), pure.
 * Medusa is the truth for customer money (1.1): a difference is reported as
 * a discrepancy, never corrected here. Only confirmed entries that still
 * count (net not zero after corrections) take part; estimated and pending
 * references are ignored by design.
 */
export type ReconOrderInput = {
  order_id: string
  /** Every ledger entry of this order (all periods), corrections included. */
  entries: readonly LedgerEntry[]
  /** Medusa payment facts, or null when Medusa has no readable payment data. */
  facts: MedusaPaymentFacts | null
  /** Why facts are null; payments Medusa has but cannot be read are always reported. */
  facts_reason?: FactsReason | null
  /** Accepted supplier orders, or null when no source is wired (check not run). */
  supplier_orders: readonly AcceptedSupplierOrder[] | null
}

/** Why Medusa facts are missing; anything but `no_payments` is always reported. */
export type FactsReason =
  | "no_payments"
  | "mixed_currency"
  | "unconvertible_amount"
  | "order_store_mismatch"

type Root = { entry: LedgerEntry; net: bigint }

function confirmedRoots(
  entries: readonly LedgerEntry[],
  kind: LedgerEntry["kind"]
): Root[] {
  return entries
    .filter((e) => e.kind === kind && e.status === "confirmed")
    .map((entry) => ({ entry, net: netOfBig(entry, entries) }))
    .filter((r) => r.net !== 0n)
}

/** One finding; BigInt values outside the safe range are stored as null with `overflow` in details. */
const d = (
  order_id: string,
  code: Discrepancy["code"],
  ref: string,
  expected: number | bigint | null,
  actual: number | bigint | null,
  currency: string | null,
  details: Discrepancy["details"] = {}
): Discrepancy => {
  const conv = (v: number | bigint | null) =>
    v === null ? null : typeof v === "bigint" ? toSafe(v) : v
  const expected_minor = conv(expected)
  const actual_minor = conv(actual)
  const overflow =
    (expected !== null && expected_minor === null) ||
    (actual !== null && actual_minor === null)
  return {
    order_id,
    code,
    ref,
    expected_minor,
    actual_minor,
    currency,
    details: overflow ? { ...details, overflow: "out_of_safe_range" } : details,
  }
}

export function reconcileOrder(input: ReconOrderInput): Discrepancy[] {
  const { order_id, entries, facts } = input
  const out: Discrepancy[] = []
  const captures = confirmedRoots(entries, "customer_capture_ref")
  const refunds = confirmedRoots(entries, "customer_refund_ref")
  // Chargebacks and reversals (4.7.1): ledger-only customer money.
  const chargebacks = [
    ...confirmedRoots(entries, "chargeback"),
    ...confirmedRoots(entries, "chargeback_reversal"),
  ]
  const references = captures.length + refunds.length + chargebacks.length

  if (!facts) {
    const reason = input.facts_reason ?? "no_payments"
    if (references > 0 || reason !== "no_payments") {
      out.push(
        d(order_id, "medusa_facts_missing", "facts", null, null, null, {
          references,
          reason,
        })
      )
    }
  } else {
    const cur = facts.currency
    for (const r of [...captures, ...refunds, ...chargebacks]) {
      if (r.entry.currency !== cur) {
        out.push(
          d(
            order_id,
            "customer_currency_mismatch",
            r.entry.id,
            null,
            r.net,
            r.entry.currency,
            {
              medusa_currency: cur,
              entry_id: r.entry.id,
            }
          )
        )
      }
    }
    const caps = captures.filter((r) => r.entry.currency === cur)
    const refs = refunds.filter((r) => r.entry.currency === cur)
    const ledgerCaptured = bigSum(caps.map((r) => r.net))
    if (ledgerCaptured !== BigInt(facts.captured_minor)) {
      out.push(
        d(
          order_id,
          "capture_ref_mismatch",
          "capture",
          facts.captured_minor,
          ledgerCaptured,
          cur
        )
      )
    }
    const medusaRefunded = bigSum(facts.refunds.map((r) => r.amount_minor))
    // Refund references are money out (negative); compare magnitudes.
    const ledgerRefunded = -bigSum(refs.map((r) => r.net))
    const worst =
      medusaRefunded > ledgerRefunded ? medusaRefunded : ledgerRefunded
    if (worst > BigInt(facts.captured_minor)) {
      out.push(
        d(
          order_id,
          "refunds_exceed_captures",
          "refunds",
          facts.captured_minor,
          worst,
          cur,
          {
            medusa_refunded_minor: toSafe(medusaRefunded),
            ledger_refunded_minor: toSafe(ledgerRefunded),
          }
        )
      )
    }
    // Chargebacks: a reversal never exceeds the chargebacks of the order,
    // and refunds plus net chargebacks never exceed the captured money.
    const cbs = chargebacks.filter((r) => r.entry.currency === cur)
    const cbOut = -bigSum(
      cbs.filter((r) => r.entry.kind === "chargeback").map((r) => r.net)
    )
    const cbIn = bigSum(
      cbs
        .filter((r) => r.entry.kind === "chargeback_reversal")
        .map((r) => r.net)
    )
    if (cbIn > cbOut) {
      out.push(
        d(
          order_id,
          "chargeback_reversal_unmatched",
          "chargebacks",
          cbOut,
          cbIn,
          cur,
          {
            chargebacks_minor: toSafe(cbOut),
            reversals_minor: toSafe(cbIn),
          }
        )
      )
    }
    const charged = cbOut > cbIn ? cbOut - cbIn : 0n
    if (
      charged > 0n &&
      worst <= BigInt(facts.captured_minor) &&
      worst + charged > BigInt(facts.captured_minor)
    ) {
      out.push(
        d(
          order_id,
          "chargebacks_exceed_captures",
          "chargebacks",
          facts.captured_minor,
          worst + charged,
          cur,
          {
            refunded_minor: toSafe(worst),
            chargebacks_net_minor: toSafe(charged),
          }
        )
      )
    }
    const medusaIds = new Set<string>()
    for (const mr of facts.refunds) {
      medusaIds.add(mr.refund_id)
      const matched = refs.filter((r) => r.entry.source_ref === mr.refund_id)
      if (matched.length === 0) {
        out.push(
          d(
            order_id,
            "refund_ref_missing",
            mr.refund_id,
            mr.amount_minor,
            0,
            cur,
            { refund_id: mr.refund_id }
          )
        )
        continue
      }
      const got = -bigSum(matched.map((r) => r.net))
      if (got !== BigInt(mr.amount_minor)) {
        out.push(
          d(
            order_id,
            "refund_ref_mismatch",
            mr.refund_id,
            mr.amount_minor,
            got,
            cur,
            { refund_id: mr.refund_id }
          )
        )
      }
    }
    const unmatched = new Map<string, bigint[]>()
    for (const r of refs) {
      if (medusaIds.has(r.entry.source_ref)) continue
      const list = unmatched.get(r.entry.source_ref) ?? []
      list.push(r.net)
      unmatched.set(r.entry.source_ref, list)
    }
    for (const [source_ref, nets] of [...unmatched].sort(([a], [b]) =>
      a < b ? -1 : 1
    )) {
      out.push(
        d(order_id, "refund_ref_unmatched", source_ref, 0, -bigSum(nets), cur, {
          source_ref,
        })
      )
    }
  }

  if (input.supplier_orders) {
    const costs = confirmedRoots(entries, "supplier_cost")
    for (const so of input.supplier_orders) {
      const mine = costs.filter(
        (r) => r.entry.supplier_order_id === so.supplier_order_id
      )
      const wrong = mine.filter((r) => r.entry.currency !== so.currency)
      for (const r of wrong) {
        out.push(
          d(
            order_id,
            "supplier_cost_currency_mismatch",
            r.entry.id,
            null,
            r.net,
            r.entry.currency,
            {
              supplier_order_id: so.supplier_order_id,
              supplier_order_currency: so.currency,
              entry_id: r.entry.id,
            }
          )
        )
      }
      if (mine.length === 0) {
        out.push(
          d(
            order_id,
            "supplier_cost_missing",
            so.supplier_order_id,
            null,
            0,
            so.currency,
            {
              supplier_order_id: so.supplier_order_id,
            }
          )
        )
      }
    }
  }
  return out
}

/** The ExceptionPort's dedupe_key limit (ops_exception rules). */
export const DEDUPE_KEY_MAX = 300
const SAFE_KEY = /^[A-Za-z0-9_:.\/-]+$/

/**
 * Stable key: one open exception per discrepancy across runs. When the plain
 * key would be longer than the port allows or holds other characters, the
 * key is `recon-v1:sha256:<hex>` over the plain key (still stable).
 */
export function discrepancyDedupeKey(store_id: string, x: Discrepancy): string {
  const plain = `recon-v1:${store_id}:${x.order_id ?? "-"}:${x.code}:${x.ref}`
  if (plain.length <= DEDUPE_KEY_MAX && SAFE_KEY.test(plain)) return plain
  return `recon-v1:sha256:${createHash("sha256").update(plain).digest("hex")}`
}

const SEVERITY: Record<Discrepancy["code"], "medium" | "high" | "critical"> = {
  medusa_facts_missing: "high",
  customer_currency_mismatch: "high",
  capture_ref_mismatch: "high",
  refunds_exceed_captures: "critical",
  refund_ref_missing: "medium",
  refund_ref_mismatch: "high",
  refund_ref_unmatched: "high",
  supplier_cost_missing: "medium",
  supplier_cost_currency_mismatch: "medium",
  chargebacks_exceed_captures: "critical",
  chargeback_reversal_unmatched: "high",
}
export const discrepancySeverity = (code: Discrepancy["code"]) => SEVERITY[code]
