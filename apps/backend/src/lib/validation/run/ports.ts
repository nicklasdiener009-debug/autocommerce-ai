import type { ProductValidationModuleService } from "../../../modules/product-validation"
import type {
  AttestationRow,
  CostInputRow,
} from "../../../modules/product-validation/service"
import type {
  RawLink,
  RawOffer,
  RawQuality,
  RawRun,
} from "../../research/inputs"
import type { LifecyclePort, ScoreRow } from "../../research/ports"
import type { LockPort } from "../../supplier/orchestrator/lock"
import type { ImageFact, Market } from "../types"

/**
 * What a validation run needs, as ports (product-lifecycle.md section 7.1).
 * `ValidationSource` only reads; `ValidationStore` is the
 * `product_validation` module. Unit tests use in-memory fakes; medusa.ts
 * wires the real modules.
 */

export type RawPrice = {
  currency_code: string
  amount: unknown
  price_list_id: string | null
  /** Null without a price list, or when the list could not be read. */
  price_list: {
    /** `override` or `sale`; null when unknown. */
    type?: string | null
    status: string
    starts_at: string | Date | null
    ends_at: string | Date | null
    rules_count: number
    /** `values` is empty when the rule could not be read. */
    rules: { attribute: string; values?: string[] }[]
  } | null
  min_quantity: number | null
  max_quantity: number | null
  rules_count: number
  rules: { attribute: string; operator: string; value: string }[]
}

export type RawProduct = {
  id: string
  /** Base text: what a customer reads where no translation applies. */
  title: string | null
  subtitle: string | null
  description: string | null
  thumbnail: string | null
  image_urls: string[]
  categories: { id: string; is_active: boolean; is_internal: boolean }[]
  options: {
    id: string
    title: string
    values: { id: string; value: string }[]
  }[]
  variants: {
    id: string
    title: string | null
    sku: string | null
    thumbnail: string | null
    manage_inventory: boolean
    allow_backorder: boolean
    options: { option_id: string; value_id: string; value: string }[]
    prices: RawPrice[]
  }[]
}

/** A stored translation of the product, a variant, an option or its value. */
export type RawTranslation = {
  reference_id: string
  locale_code: string
  translations: Record<string, unknown> | null
}

export type RawShippingOption = {
  id: string
  type_code: string | null
  rules: { attribute: string; operator: string; value: unknown }[]
  /** Countries its service zone covers completely. */
  countries: string[]
  /** Its fulfilment set belongs to a stock location of the storefront's sales channel. */
  in_storefront_channel: boolean
  /** Type of the fulfilment set, for example "shipping" or "pickup". */
  fulfillment_set_type: string | null
  provider_enabled: boolean | null
  /** "flat" uses `prices`; "calculated" is known only for a real cart. */
  price_type: string | null
  prices: RawPrice[]
}

/**
 * The store a run validates for (product-lifecycle.md section 7.2): its
 * sales channel, its own `override` price list and its market.
 */
export type StoreContext = {
  id: string
  sales_channel_id: string
  price_list_id: string
  market: Market
}

/**
 * A price as Medusa calculates it for a variant with the store's sales
 * channel and the market's region in the context.
 */
export type CalculatedPrice = {
  variant_id: string
  market: Market
  amount: unknown
  currency_code: string
  /** The list the calculated price comes from; null for a base price. */
  price_list_id: string | null
}

/** Stored rows of one link, read at `now`; nothing is interpreted yet. */
export type RawValidation = {
  now: Date
  /** Null or absent: a run without a store (PROMPT-006), eligible for none. */
  store?: StoreContext | null
  /** Read only for a store; one row per variant and market of the store. */
  calculated?: CalculatedPrice[]
  link: RawLink
  /** Supplier variants as the link holds them, in any order. */
  supplier_variants: {
    external_variant_id: string
    variant_id: string | null
    sku: string | null
    gtin: string | null
    raw_identifiers: Record<string, string> | null
  }[]
  quality: RawQuality | null
  runs: RawRun[]
  offers: (RawOffer & {
    stock_run_id?: string | null
    cost_run_id?: string | null
  })[]
  /** Null when the registry has no such supplier. */
  supplier: {
    status: string
    health: string
    stock_max_age_minutes?: number
    cost_max_age_minutes?: number
    price_alert_threshold_bp?: number
  } | null
  /** Latest research score of the link's candidate. */
  score: Pick<ScoreRow, "id" | "disqualifiers"> | null
  /** Match candidates still `proposed`. */
  open_match_ids: string[]
  /** Open alerts that hold a cost back until an operator decides. */
  pending_cost_alert_ids: string[]
  /** Every automatic promotion; the inputs decide which could apply. */
  promotions: RawPromotion[]
  /** Null when the Medusa product does not exist (any more). */
  product: RawProduct | null
  /** The de-DE and nl-NL rows of the product and its parts. */
  translations: RawTranslation[]
  regions: { id: string; currency_code: string; countries: string[] }[]
  price_preferences: {
    attribute: string
    value: string | null
    is_tax_inclusive: boolean | null
  }[]
  /** Options of the product's shipping profile. */
  shipping_options: RawShippingOption[]
  cost_inputs: CostInputRow[]
  attestations: AttestationRow[]
  image_hosts: string[]
}

export type RawPromotion = {
  id: string
  status: string | null
  /** `items`, `order` or `shipping_methods`; null when unreadable. */
  target_type: string | null
  campaign_ends_at: string | Date | null
  /** Conditions on the items the promotion lowers. */
  target_rules: { attribute: string; operator: string; values: string[] }[]
}

export interface ValidationSource {
  /** Null for an unknown link. */
  findLink(link_id: string): Promise<{ product_id: string | null } | null>
  /** Null for an unknown link. Prices are read for `store` when given. */
  load(
    link_id: string,
    store?: StoreContext | null
  ): Promise<RawValidation | null>
}

/** Stores, from the `store_launch` module. */
export interface StorePort {
  /**
   * The store a run can validate for. Throws `ValidationError` 404
   * `store_not_found` for an unknown store and 409 `store_misconfigured`
   * when it fails its setup check.
   */
  forRun(store_id: string): Promise<StoreContext>
  /** The store as stored, without the setup check; null when unknown. */
  find(store_id: string): Promise<StoreContext | null>
}

export type ValidationStore = Pick<
  ProductValidationModuleService,
  | "startRun"
  | "finishRun"
  | "latestFinishedRun"
  | "latestFinishedRunsByStore"
  | "getRun"
  | "listRuns"
  | "addAttestation"
  | "addCostInput"
>

/** One fact per URL, in input order. A fact's `url` can be a cleaned form. */
export type ImageChecker = (urls: string[]) => Promise<ImageFact[]>

export type ValidationDeps = {
  source: ValidationSource
  store: ValidationStore
  stores: StorePort
  lifecycle: LifecyclePort
  lock: LockPort
  checkImages: ImageChecker
}
