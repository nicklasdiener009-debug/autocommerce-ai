import { MAX_LINE_QUANTITY } from "./cart"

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
