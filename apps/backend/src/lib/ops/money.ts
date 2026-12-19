import { MedusaError } from "@medusajs/framework/utils"

/**
 * Integer minor-unit helpers (commerce-operations.md section 1.4, frozen v1).
 * CEO-owned. All authoritative money is a safe integer of minor units.
 */
export function assertMinor(value: number, label = "amount_minor"): number {
  if (!Number.isSafeInteger(value)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `invalid_money: ${label} must be a safe integer`
    )
  }
  return value
}

export function assertCurrency(value: string): string {
  if (!/^[a-z]{3}$/.test(value)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "invalid_currency: expected ISO 4217 lowercase"
    )
  }
  return value
}

function toBig(n: number, label: string): bigint {
  return BigInt(assertMinor(n, label))
}

function fromBig(n: bigint): number {
  const out = Number(n)
  if (!Number.isSafeInteger(out)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "invalid_money: result exceeds safe integer range"
    )
  }
  return out
}

/** Integer division rounding half away from zero ("round half up" on magnitudes, contract 1.4). */
export function divRoundHalfUp(numerator: number, denominator: number): number {
  const n = toBig(numerator, "numerator")
  const d = toBig(denominator, "denominator")
  if (d === 0n) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "division_by_zero")
  }
  const negative = n < 0n !== d < 0n
  const an = n < 0n ? -n : n
  const ad = d < 0n ? -d : d
  const q = (an * 2n + ad) / (ad * 2n)
  return fromBig(negative ? -q : q)
}

/** Truncating integer division (toward zero). */
export function divTrunc(numerator: number, denominator: number): number {
  const d = toBig(denominator, "denominator")
  if (d === 0n) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "division_by_zero")
  }
  return fromBig(toBig(numerator, "numerator") / d)
}

/** Ceiling integer division. */
export function divCeil(numerator: number, denominator: number): number {
  const n = toBig(numerator, "numerator")
  const d = toBig(denominator, "denominator")
  if (d === 0n) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "division_by_zero")
  }
  const q = n / d
  const r = n % d
  return fromBig(r !== 0n && r > 0n === d > 0n ? q + 1n : q)
}

/** Floor integer division. */
export function divFloor(numerator: number, denominator: number): number {
  const n = toBig(numerator, "numerator")
  const d = toBig(denominator, "denominator")
  if (d === 0n) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "division_by_zero")
  }
  const q = n / d
  const r = n % d
  return fromBig(r !== 0n && r > 0n !== d > 0n ? q - 1n : q)
}

function bigDiv(
  n: bigint,
  d: bigint,
  rounding: "half_up" | "trunc" | "ceil" | "floor"
): bigint {
  const q = n / d
  const r = n % d
  if (r === 0n) {
    return q
  }
  const positive = r > 0n === d > 0n
  switch (rounding) {
    case "trunc":
      return q
    case "ceil":
      return positive ? q + 1n : q
    case "floor":
      return positive ? q : q - 1n
    case "half_up": {
      const twice = (r < 0n ? -r : r) * 2n
      const ad = d < 0n ? -d : d
      return twice >= ad ? (positive ? q + 1n : q - 1n) : q
    }
  }
}

/** amount * bp / 10000 with the given rounding; exact in BigInt until the final result. */
export function applyBp(
  amount: number,
  bp: number,
  rounding: "half_up" | "trunc" | "ceil" | "floor"
): number {
  return fromBig(
    bigDiv(toBig(amount, "amount") * toBig(bp, "bp"), 10000n, rounding)
  )
}

/** Compare the truncated increase in basis points without narrowing the ratio. */
export function exceedsIncreaseBp(
  amount: number,
  baseline: number,
  thresholdBp: number
): boolean {
  const base = toBig(baseline, "baseline")
  if (base <= 0n) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_baseline")
  }
  const delta = toBig(amount, "amount") - base
  const limit = toBig(thresholdBp, "threshold_bp")
  return delta > 0n && bigDiv(delta * 10000n, base, "trunc") > limit
}

export function sumMinor(values: readonly number[]): number {
  let total = 0n
  for (const v of values) {
    total += toBig(v, "value")
  }
  return fromBig(total)
}
