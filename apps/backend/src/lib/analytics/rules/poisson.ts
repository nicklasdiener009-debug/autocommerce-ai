import { invalid } from "./amounts"

/** A 95 % range for display; not money, so `number` is allowed. */
export type PoissonRange = { low: number; high: number }

const TAIL = 0.025

/** P(X <= k) for X ~ Poisson(mean), summed in log space. */
function poissonCdf(k: number, mean: number): number {
  const log_mean = Math.log(mean)
  let log_term = -mean
  let sum = Math.exp(log_term)
  for (let i = 1; i <= k; i++) {
    log_term += log_mean - Math.log(i)
    sum += Math.exp(log_term)
  }
  return Math.min(sum, 1)
}

/** Smallest mean (to ~1e-9) at which `f` drops to `target`; `f` decreases. */
function solve(f: (mean: number) => number, target: number, hi: number) {
  let lo = 0
  for (let i = 0; i < 200 && hi - lo > 1e-9; i++) {
    const mid = (lo + hi) / 2
    if (f(mid) > target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** Above this, the exact sum is O(n) per step, so an approximation is used. */
export const EXACT_UP_TO = 1000

/** Standard normal 97.5 % quantile. */
const Z = 1.959963984540054

/** Wilson–Hilferty chi-square quantile for `k` degrees of freedom. */
function chi2(z: number, k: number): number {
  const c = 2 / (9 * k)
  return k * (1 - c + z * Math.sqrt(c)) ** 3
}

/** Wilson–Hilferty form of the Garwood interval; O(1). Exported for tests. */
export function approxPoissonRange(n: number): PoissonRange {
  return { low: chi2(-Z, 2 * n) / 2, high: chi2(Z, 2 * n + 2) / 2 }
}

/**
 * Exact (Garwood) 95 % Poisson interval for `n` observed orders:
 * low = chi2(0.025, 2n) / 2 and high = chi2(0.975, 2n + 2) / 2, worked out
 * from the Poisson sum (low solves P(X >= n) = 0.025, high solves
 * P(X <= n) = 0.025; low is 0 for n = 0) up to `EXACT_UP_TO`, and with the
 * Wilson–Hilferty approximation above it (within 0.1 at n = 1000).
 * Reports show it from `min_settled_orders` orders.
 *
 * @throws MedusaError (INVALID_DATA) unless n is a non-negative safe integer.
 */
export function poissonRange(n: number): PoissonRange {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw invalid("n must be a non-negative integer")
  }
  if (n > EXACT_UP_TO) return approxPoissonRange(n)
  return exactPoissonRange(n)
}

/** The exact interval by bisection over the Poisson sum. Exported for tests. */
export function exactPoissonRange(n: number): PoissonRange {
  const hi = n + 20 * Math.sqrt(n + 1) + 20
  const low = n === 0 ? 0 : solve((m) => poissonCdf(n - 1, m), 1 - TAIL, hi)
  const high = solve((m) => poissonCdf(n, m), TAIL, hi)
  return { low, high }
}
