import { MedusaError } from "@medusajs/framework/utils"
import {
  applyBp,
  assertMinor,
  divCeil,
  divFloor,
  divTrunc,
  sumMinor,
} from "../ops/money"
import {
  exponentOf,
  type CurrencyRole,
  type RoleMoney,
  type SupportedCurrency,
} from "./exponents"
import { isRateFresh, parseExchangeRate, type RateError } from "./rates"

/**
 * Currency conversion (commerce-operations.md section 9.1, frozen v1).
 * Formula and rounding: FORMULAS.md in src/lib/pricing, section "Currency".
 */
export const CONVERSION_ROUNDINGS = [
  "round_half_up",
  "floor",
  "ceil",
  "trunc",
] as const
export type ConversionRounding = (typeof CONVERSION_ROUNDINGS)[number]

export type ConversionPolicy = {
  rounding: ConversionRounding
  /** Oldest acceptable rate age in seconds, inclusive. */
  max_age_s: number
}

export const IDENTITY_RATE_VERSION = "identity"

export type ConversionResult =
  | {
      amount_minor: number
      rate_version: string
      /** The rate used; 1,000,000 for the identity conversion. */
      rate_ppm: number
      rounding: ConversionRounding
    }
  | { error: RateError }

const POW10 = [1, 10, 100, 1000, 10000, 100000, 1000000, 10000000, 100000000]

/**
 * `x = amount * rate_ppm / 10^k` with the stated rounding, for k >= 4,
 * using only money.ts. `applyBp` divides the exact BigInt product by 10^4;
 * nested floor, ceil and trunc divisions by positive divisors are exact, so
 * dividing again by 10^(k-4) gives the same result as one division by 10^k.
 * Half away from zero is computed on the magnitude as
 * `floor((|amount| * rate + 10^k / 2) / 10^k)`, then the sign is restored.
 */
function scaleRound(
  amount: number,
  rate_ppm: number,
  k: number,
  rounding: ConversionRounding
): number {
  const rest = POW10[k - 4]
  switch (rounding) {
    case "floor":
      return divFloor(applyBp(amount, rate_ppm, "floor"), rest)
    case "ceil":
      return divCeil(applyBp(amount, rate_ppm, "ceil"), rest)
    case "trunc":
      return divTrunc(applyBp(amount, rate_ppm, "trunc"), rest)
    case "round_half_up": {
      if (k === 4) {
        return applyBp(amount, rate_ppm, "half_up")
      }
      const magnitude = amount < 0 ? -amount : amount
      // 10^k / 2 / 10^4 = 10^(k-4) / 2, an integer for k >= 5.
      const half = rest / 2
      const q = divFloor(
        sumMinor([applyBp(magnitude, rate_ppm, "floor"), half]),
        rest
      )
      return amount < 0 ? -q : q
    }
  }
}

function assertPolicy(policy: ConversionPolicy): void {
  if (!CONVERSION_ROUNDINGS.includes(policy.rounding)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "invalid_policy: rounding"
    )
  }
  if (!Number.isSafeInteger(policy.max_age_s) || policy.max_age_s < 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "invalid_policy: max_age_s must be a non-negative integer"
    )
  }
}

/**
 * Converts `amount_minor` of `from` into `to` minor units:
 * `out = amount * rate_ppm * 10^e_to / (10^6 * 10^e_from)`, rounded once.
 * The rate must be exactly `from -> to`, valid and fresh at `now`; otherwise
 * the answer is `rate_missing` or `rate_stale`, never a substitute rate.
 * Same currency returns the amount unchanged with `rate_version: "identity"`.
 *
 * `now` is an explicit argument (the contract signature leaves it implicit)
 * so the function stays pure and testable.
 *
 * @throws for a non-integer amount, an unsupported currency or an invalid policy.
 */
export function convert(
  amount_minor: number,
  from: string,
  to: string,
  rate: unknown,
  policy: ConversionPolicy,
  now: Date
): ConversionResult {
  assertMinor(amount_minor)
  const eFrom = exponentOf(from)
  const eTo = exponentOf(to)
  assertPolicy(policy)
  if (!Number.isFinite(now.getTime())) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_now")
  }
  if (from === to) {
    return {
      amount_minor,
      rate_version: IDENTITY_RATE_VERSION,
      rate_ppm: 1_000_000,
      rounding: policy.rounding,
    }
  }
  const parsed =
    rate === null || rate === undefined ? null : parseExchangeRate(rate)
  if (!parsed || parsed.base !== from || parsed.quote !== to) {
    return { error: "rate_missing" }
  }
  if (!isRateFresh(parsed, now, policy.max_age_s)) {
    return { error: "rate_stale" }
  }
  // k = 6 + e_from - e_to; with exponents 0..2 this is 4..8.
  const k = 6 + eFrom - eTo
  return {
    amount_minor: scaleRound(amount_minor, parsed.rate_ppm, k, policy.rounding),
    rate_version: parsed.version,
    rate_ppm: parsed.rate_ppm,
    rounding: policy.rounding,
  }
}

/**
 * Role-aware conversion: the source role and the target role are both
 * explicit, so a supplier cost only becomes a storefront or reporting amount
 * through a recorded conversion.
 */
export function convertMoney<
  From extends CurrencyRole,
  To extends CurrencyRole,
>(
  money: RoleMoney<From>,
  toRole: To,
  toCurrency: SupportedCurrency,
  rate: unknown,
  policy: ConversionPolicy,
  now: Date
):
  | {
      money: RoleMoney<To>
      rate_version: string
      rate_ppm: number
      rounding: ConversionRounding
    }
  | { error: RateError } {
  const result = convert(
    money.amount_minor,
    money.currency,
    toCurrency,
    rate,
    policy,
    now
  )
  if ("error" in result) {
    return result
  }
  return {
    money: {
      role: toRole,
      amount_minor: result.amount_minor,
      currency: toCurrency,
    },
    rate_version: result.rate_version,
    rate_ppm: result.rate_ppm,
    rounding: result.rounding,
  }
}
