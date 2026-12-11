/**
 * Sums of stored amounts never fail (SEC-0915-07). Each entry is a safe
 * integer, but a sum of several can leave the safe range, so sums are
 * BigInt end to end and only converted at the edge: `toSafe` gives `null`
 * for a value outside Number's safe integer range, and callers flag it.
 */
const MAX = BigInt(Number.MAX_SAFE_INTEGER)

export function bigSum(values: readonly (number | bigint)[]): bigint {
  let total = 0n
  for (const v of values) total += BigInt(v)
  return total
}

/** The value as a safe-integer number, or null when it is out of range. */
export function toSafe(value: bigint): number | null {
  return value > MAX || value < -MAX ? null : Number(value)
}
