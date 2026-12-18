import { amount, invalid } from "./amounts"
import { largestRemainder } from "./refund-split"

const BP = 10000n

/** One shipping method of an order: total with VAT and its charged rate. */
export type ShippingMethodInput = {
  method_id: string
  /** What the customer paid for it after discounts, VAT included, cents. */
  total: string
  /** Charged VAT rate in basis points ("0" for an untaxed method). */
  vat_bp: string
}

/** contribution-v1's net-of-VAT rounding (half up), as in the refund split. */
const exclVat = (gross: bigint, vat_bp: bigint) => {
  const d = BP + vat_bp
  return (2n * gross * BP + d) / (2n * d)
}

/**
 * `order-contribution-v2` shipping income of one order, without VAT and
 * after shipping refunds (commerce-operations.md 4.7.2, PROPOSED):
 * `Σ (exclVat(method.total) - shipping refund of the method without VAT)`.
 * The refund of a method is its newest `refund_minor` entry, already
 * without VAT ("0" without one). BigInt only. Pure.
 *
 * @throws MedusaError (INVALID_DATA) on a malformed amount or rate, or a
 *   method whose refund is larger than its income without VAT.
 */
export function shippingNetRevenue(
  methods: readonly ShippingMethodInput[],
  refunds_excl_vat: ReadonlyMap<string, string>
): bigint {
  let net = 0n
  for (const m of methods) {
    const gross = amount(m.total, "shipping_total")
    const rate = amount(m.vat_bp, "vat_bp")
    const refund = amount(refunds_excl_vat.get(m.method_id) ?? "0", "refund")
    const income = exclVat(gross, rate)
    if (refund > income)
      throw invalid("a shipping refund is larger than its shipping income")
    net += income - refund
  }
  return net
}

/**
 * Splits an order's shipping income (from `shippingNetRevenue`) over its
 * counted lines in proportion to the line totals by largest remainder,
 * ties to the earlier line, all-zero totals as equal; the same rule as the
 * payment fee split. One share per line, in the given order.
 */
export function splitShippingRevenue(
  net: bigint,
  line_totals: readonly string[]
): string[] {
  if (line_totals.length === 0) throw invalid("an order has at least one line")
  if (net < 0n) throw invalid("shipping income cannot be negative")
  const weights = line_totals.map((t) => amount(t, "line_total"))
  return largestRemainder(net, weights).map(String)
}
