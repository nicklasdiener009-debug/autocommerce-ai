import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { isSupportedCurrency, type SupportedCurrency } from "./exponents"

/**
 * Exchange rates (commerce-operations.md section 9.1, frozen v1).
 * `rate_ppm` = quote major units per 1,000,000 base major units, integer.
 * Rates come from an external or simulated source, so they are untrusted
 * data and are validated here before any use.
 */
export type ExchangeRate = {
  base: SupportedCurrency
  quote: SupportedCurrency
  rate_ppm: number
  source: string
  /** ISO-8601 UTC time the source observed the rate. */
  observed_at: string
  version: string
}

const currencySchema = z
  .string()
  .refine(isSupportedCurrency, { message: "unsupported_currency" })

export const exchangeRateSchema = z
  .object({
    base: currencySchema,
    quote: currencySchema,
    rate_ppm: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    source: z.string().min(1).max(128),
    observed_at: z.iso.datetime({ offset: true }),
    version: z.string().min(1).max(128),
  })
  .strict()
  .refine((r) => r.base !== r.quote, { message: "rate_same_currency" })

/** Fixed-locale numeric collation, so the order never depends on the host. */
const VERSION_ORDER = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "variant",
})

export type RateError = "rate_stale" | "rate_missing"

/** Parses untrusted rate data. Returns null for anything unusable. */
export function parseExchangeRate(input: unknown): ExchangeRate | null {
  const parsed = exchangeRateSchema.safeParse(input)
  return parsed.success ? (parsed.data as ExchangeRate) : null
}

function assertMaxAge(max_age_s: number): void {
  if (!Number.isSafeInteger(max_age_s) || max_age_s < 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "invalid_policy: max_age_s must be a non-negative integer"
    )
  }
}

function assertNow(now: Date): number {
  const t = now.getTime()
  if (!Number.isFinite(t)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_now")
  }
  return t
}

/**
 * Freshness: a rate is usable when `0 <= now - observed_at <= max_age_s`
 * (whole milliseconds compared, so the bound is inclusive and exact).
 * A rate observed in the future cannot be trusted and counts as stale.
 */
export function isRateFresh(
  rate: Pick<ExchangeRate, "observed_at">,
  now: Date,
  max_age_s: number
): boolean {
  assertMaxAge(max_age_s)
  const nowMs = assertNow(now)
  const observed = Date.parse(rate.observed_at)
  if (!Number.isFinite(observed)) {
    return false
  }
  const ageMs = nowMs - observed
  return ageMs >= 0 && ageMs <= max_age_s * 1000
}

/**
 * Picks the newest valid rate for exactly `base -> quote`. Never inverts a
 * rate of the opposite direction and never falls back to an older or stale
 * one: if the newest valid rate is stale, the answer is `rate_stale`.
 * Equal `observed_at`: the greater `version` wins, compared with numeric
 * collation ("sim-10" > "sim-9"), with no implicit source priority.
 * Conflicting values or sources at the winning rank leave no usable rate.
 * Equivalent observations use the smallest raw version then timestamp so
 * even the returned metadata is independent of input order.
 */
export function selectRate(
  candidates: readonly unknown[],
  base: string,
  quote: string,
  now: Date,
  max_age_s: number
): { rate: ExchangeRate } | { error: RateError } {
  assertMaxAge(max_age_s)
  assertNow(now)
  let best: ExchangeRate | null = null
  let conflict = false
  for (const candidate of candidates) {
    const rate = parseExchangeRate(candidate)
    if (!rate || rate.base !== base || rate.quote !== quote) {
      continue
    }
    if (best === null) {
      best = rate
      continue
    }
    const a = Date.parse(rate.observed_at)
    const b = Date.parse(best.observed_at)
    const rank = a - b || VERSION_ORDER.compare(rate.version, best.version)
    if (rank > 0) {
      best = rate
      conflict = false
    } else if (rank === 0) {
      if (rate.rate_ppm !== best.rate_ppm || rate.source !== best.source) {
        conflict = true
      } else if (
        rate.version < best.version ||
        (rate.version === best.version && rate.observed_at < best.observed_at)
      ) {
        best = rate
      }
    }
  }
  if (best === null) {
    return { error: "rate_missing" }
  }
  if (!isRateFresh(best, now, max_age_s)) {
    return { error: "rate_stale" }
  }
  return conflict ? { error: "rate_missing" } : { rate: best }
}
