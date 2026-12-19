import type { Market } from "../types"
import { MARGIN_FLOOR_BP } from "../../pricing/margin-floor"

/**
 * Constants of the commercial checks (product-lifecycle.md section 7.1).
 * Changing any of them needs a new rule version.
 */

export const COMMERCIAL_FORMULA_ID = "contribution-v1"

/** Label every commercial result carries: the VAT rates are D-021 test values. */
export const VAT_LABEL = "TEST CONFIGURATION"

/** VAT in basis points per market (D-021 test rates). */
export const VAT_BP: Record<Market, bigint> = { nl: 2100n, de: 1900n }

/**
 * A margin below `fail_below_bp` fails; below `warn_below_bp` it warns. The
 * fail threshold is the one margin floor (B130-06, D-030).
 */
export const MARGIN_THRESHOLDS = {
  fail_below_bp: BigInt(MARGIN_FLOOR_BP),
  warn_below_bp: 3000n,
} as const

/** Costs the formula does not cover; listed on every margin result. */
export const NOT_INCLUDED = ["returns", "advertising", "overhead"] as const
