import type { StoreShippingOption } from "./medusa/types"

/**
 * The option the checkout adds: the cheapest one with a readable amount, ties
 * broken by id so the choice never depends on the API's list order. When no
 * option has a readable amount the lowest id wins (one option is the normal
 * case today). Returns null for an empty list.
 */
export function pickShippingOption(
  options: readonly StoreShippingOption[]
): StoreShippingOption | null {
  if (options.length === 0) return null
  const amount = (o: StoreShippingOption) =>
    typeof o.amount === "number" && Number.isFinite(o.amount) && o.amount >= 0
      ? o.amount
      : Number.POSITIVE_INFINITY
  return [...options].sort((a, b) => {
    const d = amount(a) - amount(b)
    if (d !== 0 && !Number.isNaN(d)) return d < 0 ? -1 : 1
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })[0]
}
