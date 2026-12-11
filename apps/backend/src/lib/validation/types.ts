import type {
  EvidenceClass,
  Money,
  SourceRef,
  StockState,
} from "../research/types"
import type { CheckId, Stage } from "./checks"

/**
 * Validation data types (product-lifecycle.md section 7.1). Amounts are
 * integer minor units as decimal strings, never floats. Times are ISO strings.
 */

export type { EvidenceClass, Money, SourceRef, StockState }

export const VALIDATION_RULES_VERSION = "validation-v1"

export const MARKETS = ["nl", "de"] as const
export type Market = (typeof MARKETS)[number]

/** The markets a check covers: the store's, else every market. */
export const marketsOf = (i: {
  markets?: readonly Market[]
}): readonly Market[] => i.markets ?? MARKETS

export const LOCALES = ["de-DE", "nl-NL"] as const
export type Locale = (typeof LOCALES)[number]

export const VALIDATION_STATUSES = [
  "pending",
  "passed",
  "passed_with_warnings",
  "failed",
  "blocked",
  "requires_owner_approval",
  "expired",
] as const
export type ValidationStatus = (typeof VALIDATION_STATUSES)[number]

/** The outcome of one check. `pending` and `expired` belong to runs only. */
export type CheckStatus = Exclude<ValidationStatus, "pending" | "expired">

/** `claims` answers flagged text terms (stage 4); the others are stage 9. */
export const ATTESTATION_KINDS = ["safety", "legal", "ip", "claims"] as const
export type AttestationKind = (typeof ATTESTATION_KINDS)[number]
export type AttestationDecision = "confirmed" | "rejected"

export const COST_INPUT_KINDS = [
  "shipping_cost_minor",
  "payment_fee_bp",
  "payment_fee_fixed_minor",
] as const
export type CostInputKind = (typeof COST_INPUT_KINDS)[number]

export type CheckResult = {
  check_id: CheckId
  stage: Stage
  mandatory: boolean
  status: CheckStatus
  evidence: EvidenceClass
  /** JSON facts behind the status: reasons, IDs, formula values, sources. */
  details: Record<string, unknown>
  /** Short and free of personal data and secrets. */
  message: string
}

export type ImageOutcome =
  | "ok"
  | "host_not_allowed"
  | "unreachable"
  | "unsafe"
  | "too_large"
  | "bad_format"
  | "not_checked"

export type ImageFact = {
  url: string
  /** `local_demo`: a `/demo/*.svg` storefront path, never fetched. */
  kind: "local_demo" | "remote"
  outcome: ImageOutcome
  format: "jpeg" | "png" | "webp" | "avif" | "svg" | null
  width: number | null
  height: number | null
  bytes: number | null
  checked_at: string | null
}

export type VariantInput = {
  /** Medusa variant ID. */
  id: string
  sku: string | null
  manage_inventory: boolean
  /** True sells beyond the stock even when stock is tracked. */
  allow_backorder: boolean
  /** Option title to value, in the base language. */
  options: Record<string, string>
  /** The same options as a customer sees them in each locale. */
  shown_options: Record<Locale, Record<string, string>>
}

export type SupplierVariantInput = {
  external_variant_id: string
  variant_id: string | null
  sku: string | null
  gtin: string | null
  stock_state: StockState | null
  stock_observed_at: string | null
  stock_stale: boolean | null
  /** Run that observed the stock and the cost; null cannot be traced. */
  stock_run_id: string | null
  cost_run_id: string | null
  cost: Money | null
  cost_includes_vat: boolean | null
  cost_status: "valid" | "invalid" | "missing" | "stale" | null
  cost_observed_at: string | null
}

export type CostInput = {
  id: string
  link_id: string | null
  market: Market
  kind: CostInputKind
  /** Non-negative integer as a decimal string. */
  value: string
  entered_by: string
  entered_at: string
}

export type Attestation = {
  id: string
  kind: AttestationKind
  decision: AttestationDecision
  reason_code: string
  catalogue_hash: string
  decided_by: string
  decided_at: string
}

/** Everything the rules read for one link, already loaded. */
export type ValidationInputs = {
  link_id: string
  product_id: string
  /**
   * The store the run is for (section 7.2), absent for a run without a
   * store. Prices, shipping and margins are then checked for its markets only.
   */
  store_id?: string
  /** Markets the checks cover; absent means every market (`MARKETS`). */
  markets?: Market[]
  /** ISO time the inputs were read; freshness is measured against it. */
  now: string
  link: {
    content_hash: string | null
    quarantine: string[] | null
    /** Result of the last import; blocked, failed and quarantined are defects. */
    last_result: string | null
    last_run_id: string | null
  }
  quality_score: number | null
  /** Latest research score; null when the link was never scored. */
  research: { score_id: string; disqualifiers: string[] } | null
  /** IDs of match candidates nobody has decided yet. */
  open_match_ids: string[]
  supplier: {
    id: string
    status: string
    health: string
    /** Finished, non-cancelled runs, newest first. */
    runs: ("succeeded" | "partial" | "failed")[]
    stock_max_age_minutes: number
    cost_max_age_minutes: number
    price_alert_threshold_bp: number
  }
  supplier_variants: SupplierVariantInput[]
  pending_cost_alert_ids: string[]
  /**
   * Automatic promotions that could lower what a customer pays for this
   * product, now or later (product-lifecycle.md section 7.1).
   */
  automatic_promotion_ids: string[]
  /** Hash of the Medusa content, images, options and categories. */
  catalogue_hash: string
  price_hash: string
  category_ids: string[]
  variants: VariantInput[]
  /** Stored text per locale; null when there is no row for that locale. */
  content: Record<
    Locale,
    { title: string | null; description: string | null } | null
  >
  /**
   * Other texts a customer sees, as shown in that locale: subtitle, option
   * titles and values, variant titles. `field` names the place, for example
   * "subtitle" or "option.opt_1.title". Empty texts are left out.
   */
  other_texts: { locale: Locale; field: string; text: string }[]
  /**
   * Fields named as in `other_texts` where a customer in that locale gets the
   * base (German) text because no translation is stored.
   */
  untranslated: { locale: Locale; field: string }[]
  images: ImageFact[]
  /** Remote image hosts the storefront is configured to show. */
  storefront_image_hosts: string[]
  /**
   * EUR price every customer in that market gets, for any quantity the shop
   * allows. A pair is left out when it has no price or when another price could
   * apply (price list, quantity tier, price rule), so the checks block.
   */
  prices: {
    variant_id: string
    market: Market
    price: Money
    includes_vat: boolean | null
  }[]
  shipping_options: { market: Market; id: string; is_demo: boolean }[]
  /** Latest row per key only. */
  cost_inputs: CostInput[]
  /** Latest row per kind and catalogue hash; rows for other hashes never hide the current one. */
  attestations: Attestation[]
}

/** What a finished run depends on; a change expires it (section 7.1). */
export type ValidationDependencies = {
  rule_version: string
  link_content_hash: string | null
  catalogue_hash: string
  price_hash: string
  cost_inputs_hash: string
  attestations_hash: string
  /** Stock tracking, backorders and the supplier-to-Medusa variant mapping. */
  setup_hash: string
  supplier_active: boolean
  quarantined: boolean
  research_disqualified: boolean
  cost_threshold_bp: number
  /** Per external variant ID. */
  sellable: Record<string, boolean>
  costs: Record<string, (Money & { includes_vat: boolean | null }) | null>
}
