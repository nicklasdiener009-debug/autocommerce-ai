import { z } from "@medusajs/framework/zod"
import {
  isSupportedCurrency,
  type SupportedCurrency,
} from "../currency/exponents"

/**
 * Pricing rule sets (commerce-operations.md section 7.2, frozen v1 pure part).
 * D-030 sets the minimum contribution margin at 20 % of the price excluding
 * VAT; a rule set may be stricter, never looser.
 */
export const D030_MIN_CONTRIBUTION_MARGIN_BP = 2000

export const PRICE_ROUNDINGS = ["ends_95", "ends_99", "whole", "none"] as const
export type PriceRounding = (typeof PRICE_ROUNDINGS)[number]

export type PricingRuleSet = {
  version: string
  min_contribution_margin_bp: number
  min_price_minor?: number
  max_price_minor?: number
  /** Largest change per step, in basis points of the current price, 1 or more. */
  max_change_bp: number
  min_hours_between_changes: number
  rounding: PriceRounding
  /** Currency of min/max price; required when either limit is set. */
  currency?: SupportedCurrency
  store_id?: string
  market?: string
}

const positiveMinor = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)

export const pricingRuleSetSchema = z
  .object({
    version: z.string().min(1).max(64),
    min_contribution_margin_bp: z
      .number()
      .int()
      .min(D030_MIN_CONTRIBUTION_MARGIN_BP)
      .max(9999)
      .default(D030_MIN_CONTRIBUTION_MARGIN_BP),
    min_price_minor: positiveMinor.optional(),
    max_price_minor: positiveMinor.optional(),
    max_change_bp: z.number().int().min(1).max(100000),
    min_hours_between_changes: z.number().int().min(0).max(87600),
    rounding: z.enum(PRICE_ROUNDINGS),
    currency: z
      .string()
      .refine(isSupportedCurrency, { message: "unsupported_currency" })
      .optional(),
    store_id: z.string().min(1).max(128).optional(),
    market: z.string().min(1).max(16).optional(),
  })
  .strict()
  .refine(
    (r) =>
      r.min_price_minor === undefined ||
      r.max_price_minor === undefined ||
      r.min_price_minor <= r.max_price_minor,
    { message: "min_price_minor must not exceed max_price_minor" }
  )
  .refine(
    (r) =>
      r.currency !== undefined ||
      (r.min_price_minor === undefined && r.max_price_minor === undefined),
    { message: "currency is required when a price limit is set" }
  )

/** Validates rule set input; the margin default (D-030) is applied here. */
export function parsePricingRuleSet(
  input: unknown
): { ok: true; rules: PricingRuleSet } | { ok: false; issues: string[] } {
  const parsed = pricingRuleSetSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map(
        (i) => `${i.path.join(".") || "rules"}: ${i.message}`
      ),
    }
  }
  return { ok: true, rules: parsed.data as PricingRuleSet }
}

/**
 * Picks the rule set that applies to a store and market: the most specific
 * wins (store and market, then store, then market, then global). A rule set
 * scoped to another store or market never applies. Two rule sets of the same
 * specificity are ambiguous and give an error instead of a guess.
 */
export function selectRuleSet(
  ruleSets: readonly PricingRuleSet[],
  store_id: string,
  market: string
):
  | { rules: PricingRuleSet }
  | { error: "rule_set_missing" | "rule_set_ambiguous" } {
  let best: PricingRuleSet[] = []
  let bestScore = -1
  for (const r of ruleSets) {
    if (r.store_id !== undefined && r.store_id !== store_id) continue
    if (r.market !== undefined && r.market !== market) continue
    const score =
      (r.store_id !== undefined ? 2 : 0) + (r.market !== undefined ? 1 : 0)
    if (score > bestScore) {
      best = [r]
      bestScore = score
    } else if (score === bestScore) {
      best.push(r)
    }
  }
  if (best.length === 0) return { error: "rule_set_missing" }
  if (best.length > 1) return { error: "rule_set_ambiguous" }
  return { rules: best[0] }
}
