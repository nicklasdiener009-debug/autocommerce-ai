import type { Market } from "../validation/types"

/**
 * Shared PROMPT-007 types (product-lifecycle.md section 7.2). Only the lead
 * changes this file. Amounts are integer minor units as decimal strings, times
 * are ISO strings, IDs are Medusa or module string IDs.
 */

export type { Market }

export const LAUNCH_RULES_VERSION = "launch-v1"

/** A storefront: one sales channel, one publishable key, one price list. */
export type StoreProfile = {
  id: string
  sales_channel_id: string
  publishable_key_id: string
  price_list_id: string
  market: Market
  currency: "eur"
  locales: string[]
  storefront_url: string
  publication_enabled: boolean
  restart_required: boolean
  /** PROMPT-008 section 8.1 per-store switch (D-033); default false. */
  measurement_cart_counts_enabled: boolean
  created_at: string
}

/** One price a store shows, as Medusa calculates it with the store's channel. */
export type StorePrice = {
  variant_id: string
  market: Market
  amount: string
  currency: "eur"
  tax_inclusive: boolean
}

/** A store price with its contribution margin (validation `contribution-v1`). */
export type PackagePrice = StorePrice & { margin_bp: number }

export const READINESS_CHECKS = [
  "stock_fresh",
  "cost_fresh",
  "shipping_option",
  "no_open_duplicate",
  "store_setup",
  "store_restarted",
  "publication_enabled",
  "store_prices_complete",
] as const
export type ReadinessCheckId = (typeof READINESS_CHECKS)[number]

/** `unknown` is never ready. */
export type ReadinessStatus = "ready" | "not_ready" | "unknown"

export type ReadinessResult = {
  check_id: ReadinessCheckId
  status: ReadinessStatus
  /** Stable snake_case reason for `not_ready` and `unknown`; null when ready. */
  reason: string | null
}

/** What `readiness` reads; collected by the caller, no I/O in the rules. */
export type ReadinessInputs = {
  store: StoreProfile
  /** Result of the store setup check (key, list rule and type, stock link). */
  store_setup_ok: boolean | null
  /** Variants of the product that the store must price, per store market. */
  variant_ids: string[]
  markets: Market[]
  prices: StorePrice[]
  stock_fresh: boolean | null
  cost_fresh: boolean | null
  shipping_option_markets: Market[] | null
  open_duplicate_matches: number | null
}

export type LaunchPackage = {
  id: string
  link_id: string
  product_id: string
  store_id: string
  validation_run_id: string
  prices: PackagePrice[]
  catalogue_hash: string
  readiness: ReadinessResult[]
  evidence_hash: string
  created_by: string
  created_at: string
}

/** The fields `evidenceHash` covers; order of `prices` never matters. */
export type EvidenceInputs = Pick<
  LaunchPackage,
  "link_id" | "store_id" | "validation_run_id" | "prices" | "catalogue_hash"
>

/** One store's part of a product, before or after a publication event. */
export type StoreState = {
  /** Whether the product is linked to this store's sales channel. */
  linked: boolean
  /** This store's price rows for the product; empty means none. */
  prices: StorePrice[]
}

export type ProductStatus = "draft" | "published"

export const PUBLICATION_KINDS = ["publish", "unpublish", "rollback"] as const
export type PublicationKind = (typeof PUBLICATION_KINDS)[number]

export const PUBLICATION_STATUSES = ["pending", "applied", "failed"] as const
export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number]

export type PublicationEvent = {
  id: string
  link_id: string
  product_id: string
  store_id: string
  kind: PublicationKind
  approval_id: string | null
  status: PublicationStatus
  before: { product_status: ProductStatus; store: StoreState }
  intended: { product_status: ProductStatus; store: StoreState }
  after: { product_status: ProductStatus; store: StoreState } | null
  actor_type: "admin" | "system"
  actor_id: string
  created_at: string
  finished_at: string | null
}

/**
 * Medusa steps for one store, in the order they run: prices, then the link,
 * then the product status. Every step names the store it belongs to.
 */
export type PublicationStep =
  | { kind: "set_store_prices"; store_id: string; prices: StorePrice[] }
  | { kind: "remove_store_prices"; store_id: string; variant_ids: string[] }
  | { kind: "link_store"; store_id: string }
  | { kind: "unlink_store"; store_id: string }
  | { kind: "set_product_status"; status: ProductStatus }
