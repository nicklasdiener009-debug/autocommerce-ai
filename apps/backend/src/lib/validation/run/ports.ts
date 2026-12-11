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
import type { ImageFact } from "../types"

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
  category_ids: string[]
  options: {
    id: string
    title: string
    values: { id: string; value: string }[]
  }[]
  variants: {
    id: string
    title: string | null
    sku: string | null
    manage_inventory: boolean
    options: Record<string, string>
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
}

/** Stored rows of one link, read at `now`; nothing is interpreted yet. */
export type RawValidation = {
  now: Date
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

export interface ValidationSource {
  /** Null for an unknown link. */
  findLink(link_id: string): Promise<{ product_id: string | null } | null>
  /** Null for an unknown link. */
  load(link_id: string): Promise<RawValidation | null>
}

export type ValidationStore = Pick<
  ProductValidationModuleService,
  | "startRun"
  | "finishRun"
  | "latestFinishedRun"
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
  lifecycle: LifecyclePort
  lock: LockPort
  checkImages: ImageChecker
}
