import type { MedusaPaymentFacts } from "./types"

/**
 * Turns Medusa payment data (major units, BigNumber-like) into minor-unit
 * facts. Pure. Conversion is exact or refused: an amount with more decimals
 * than the currency has, or an order whose payments mix currencies, yields
 * `null` facts with a reason, which reconciliation reports as a discrepancy.
 */
const ZERO_DECIMAL = new Set([
  "bif",
  "clp",
  "djf",
  "gnf",
  "jpy",
  "kmf",
  "krw",
  "mga",
  "pyg",
  "rwf",
  "ugx",
  "vnd",
  "vuv",
  "xaf",
  "xof",
  "xpf",
])
const THREE_DECIMAL = new Set(["bhd", "jod", "kwd", "omr", "tnd"])

export function currencyExponent(currency: string): number {
  if (ZERO_DECIMAL.has(currency)) return 0
  if (THREE_DECIMAL.has(currency)) return 3
  return 2
}

function raw(amount: unknown): string | null {
  if (amount && typeof amount === "object") {
    const o = amount as { value?: unknown; numeric?: unknown }
    if (o.value !== undefined) return String(o.value)
    if (o.numeric !== undefined) return String(o.numeric)
    return null
  }
  if (typeof amount === "number" && Number.isFinite(amount))
    return String(amount)
  if (typeof amount === "string") return amount
  return null
}

/** Exact major-to-minor conversion of a non-negative amount, or null. */
export function majorToMinor(amount: unknown, currency: string): number | null {
  const s = raw(amount)?.trim()
  if (!s) return null
  const m = /^([0-9]{1,15})(?:\.([0-9]+))?$/.exec(s)
  if (!m) return null
  const exp = currencyExponent(currency)
  const frac = (m[2] ?? "").replace(/0+$/, "")
  if (frac.length > exp) return null
  const minor =
    BigInt(m[1]) * 10n ** BigInt(exp) + BigInt(frac.padEnd(exp, "0") || "0")
  const n = Number(minor)
  return Number.isSafeInteger(n) ? n : null
}

/** The shape read from Medusa's order graph (only what reconciliation needs). */
export type MedusaOrderPayments = {
  id: string
  currency_code?: string | null
  payment_collections?: Array<{
    payments?: Array<{
      currency_code?: string | null
      captures?: Array<{ amount?: unknown } | null> | null
      refunds?: Array<{ id?: string | null; amount?: unknown } | null> | null
    } | null> | null
  } | null> | null
}

export type FactsResult =
  | { facts: MedusaPaymentFacts; reason: null }
  | {
      facts: null
      reason: "no_payments" | "mixed_currency" | "unconvertible_amount"
    }

export function factsFromOrder(order: MedusaOrderPayments): FactsResult {
  const payments = (order.payment_collections ?? [])
    .flatMap((c) => c?.payments ?? [])
    .filter(Boolean)
  if (payments.length === 0) return { facts: null, reason: "no_payments" }
  const currencies = new Set(
    payments.map((p) =>
      String(p!.currency_code ?? order.currency_code ?? "").toLowerCase()
    )
  )
  if (currencies.size !== 1) return { facts: null, reason: "mixed_currency" }
  const currency = [...currencies][0]
  if (!/^[a-z]{3}$/.test(currency))
    return { facts: null, reason: "mixed_currency" }
  let captured = 0n
  const refunds: MedusaPaymentFacts["refunds"] = []
  for (const p of payments) {
    for (const c of p!.captures ?? []) {
      const v = majorToMinor(c?.amount, currency)
      if (v === null) return { facts: null, reason: "unconvertible_amount" }
      captured += BigInt(v)
    }
    for (const r of p!.refunds ?? []) {
      const v = majorToMinor(r?.amount, currency)
      if (v === null || !r?.id)
        return { facts: null, reason: "unconvertible_amount" }
      refunds.push({ refund_id: r.id, amount_minor: v })
    }
  }
  const captured_minor = Number(captured)
  if (!Number.isSafeInteger(captured_minor))
    return { facts: null, reason: "unconvertible_amount" }
  refunds.sort((a, b) =>
    a.refund_id < b.refund_id ? -1 : a.refund_id > b.refund_id ? 1 : 0
  )
  return {
    facts: { order_id: order.id, currency, captured_minor, refunds },
    reason: null,
  }
}
