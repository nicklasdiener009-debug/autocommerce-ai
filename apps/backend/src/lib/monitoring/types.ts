import type { Market } from "../validation/types"

/**
 * Store monitoring (product-lifecycle.md section 7.2 "Monitoring"): a report
 * per published product and store. It never unpublishes or changes a price;
 * an admin decides. Findings carry IDs and reason codes only.
 */

export const MONITORING_RULES_VERSION = "monitoring-v1"

export const FINDING_CODES = [
  "store_misconfigured",
  "store_price_missing",
  "validation_expired",
  "stock_stale",
  "cost_stale",
] as const
export type FindingCode = (typeof FINDING_CODES)[number]

export const SEVERITIES = ["high", "medium"] as const
export type Severity = (typeof SEVERITIES)[number]

/** `unknown` is never fresh. */
export type Freshness = "fresh" | "stale" | "unknown"

/** One supplier link of the product, as read for one store. */
export type LinkInput = {
  link_id: string
  /** `readEligibility(link, store).eligible`; null when it could not be read. */
  eligible: boolean | null
  /** `readEligibility` reason codes (empty when eligible). */
  reasons: string[]
  stock: Freshness
  cost: Freshness
}

/** What the rules need for one product in one store; no I/O. */
export type ProductStoreInput = {
  product_id: string
  store_id: string
  /** Medusa `product.status === "published"`. */
  published: boolean
  /** The product is linked to the store's sales channel. */
  linked: boolean
  /** Every variant of the product. */
  variant_ids: string[]
  /** The markets the store sells in. */
  markets: Market[]
  /** Rows of the store's own price list, per variant and market they price. */
  prices: { variant_id: string; market: Market }[]
  /** Supplier links whose `product_id` is this product. */
  links: LinkInput[]
  /** Setup problems of the store (empty: ok); null when not checked. */
  setup_problems: string[] | null
}

export type Finding = {
  code: FindingCode
  severity: Severity
  store_id: string
  product_id: string
  /** The supplier link the finding is about; null for store and price findings. */
  link_id: string | null
  /** Variants without a store price (store_price_missing only). */
  variant_ids: string[]
  /** Markets a variant lacks a price for (store_price_missing only). */
  markets: Market[]
  /** Stable snake_case codes, sorted. */
  reasons: string[]
}

/** The supplier facts freshness is computed from (validation inputs). */
export type FreshnessInputs = {
  now: string
  supplier: { stock_max_age_minutes: number; cost_max_age_minutes: number }
  supplier_variants: {
    stock_state: string | null
    stock_observed_at: string | null
    stock_stale: boolean | null
    cost_status: "valid" | "invalid" | "missing" | "stale" | null
    cost_observed_at: string | null
  }[]
}
