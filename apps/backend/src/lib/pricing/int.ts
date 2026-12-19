import {
  applyBp,
  divCeil,
  divFloor,
  divRoundHalfUp,
  divTrunc,
  sumMinor,
} from "../ops/money"

/**
 * Integer helpers built only on src/lib/ops/money.ts (contract 1.4).
 * `applyBp(a, b, r)` computes `a * b / 10^4` exactly in BigInt, so
 * `applyBp(b, 10^8, "trunc") = b * 10^4` and
 * `applyBp(a, b * 10^4, "trunc") = a * b`, both exact (no remainder).
 * Every result is checked to be a safe integer by money.ts.
 */
export type Rounding = "half_up" | "trunc" | "ceil" | "floor"

const E8 = 100_000_000

/** Scale the smaller magnitude so every safe product has a safe intermediate. */
export function mulMinor(a: number, b: number): number {
  const [small, large] = Math.abs(a) <= Math.abs(b) ? [a, b] : [b, a]
  return applyBp(large, applyBp(small, E8, "trunc"), "trunc")
}

/** `n / d` with the given rounding. */
export function div(n: number, d: number, rounding: Rounding): number {
  switch (rounding) {
    case "half_up":
      return divRoundHalfUp(n, d)
    case "trunc":
      return divTrunc(n, d)
    case "ceil":
      return divCeil(n, d)
    case "floor":
      return divFloor(n, d)
  }
}

/** `x * 10000 / d` with the given rounding: a ratio in basis points. */
export function ratioBp(x: number, d: number, rounding: Rounding): number {
  return div(applyBp(x, E8, "trunc"), d, rounding)
}

/** `a - b`, exact and safe-integer checked. */
export function subMinor(a: number, b: number): number {
  return sumMinor([a, -b])
}
