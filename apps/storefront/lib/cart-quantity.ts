import { MAX_LINE_QUANTITY } from "./cart"

export type CartQuantityLine = {
  variant_id?: string | null
  quantity: number
}

/** Whether adding quantity keeps this variant's merged cart line within its cap. */
export function canAddLineQuantity(
  items: readonly CartQuantityLine[],
  variantId: string,
  quantity: number
): boolean {
  if (!Number.isSafeInteger(quantity) || quantity < 1) return false

  let existing = 0
  for (const item of items) {
    if (item.variant_id !== variantId) continue
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 0) return false
    existing += item.quantity
  }
  return existing + quantity <= MAX_LINE_QUANTITY
}

/** Existing over-limit carts may keep their current value while the user reduces it. */
export function isUnchangedOverLimitQuantity(
  requested: unknown,
  current: number
): boolean {
  return (
    typeof requested === "string" &&
    Number.isSafeInteger(current) &&
    current > MAX_LINE_QUANTITY &&
    requested === String(current)
  )
}
