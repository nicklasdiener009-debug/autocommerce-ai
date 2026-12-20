import type {
  Capabilities,
  MappingConfig,
  SafeLogger,
  StockState,
  SupplierId,
} from "../contract"

/**
 * The narrow interfaces the stock and cost services depend on
 * (supplier-pipeline.md section 2: D depends on the contract, normalisation
 * and the `supplier_catalogue` lookups only). Production adapters are in
 * `medusa.ts`; tests use in-memory fakes. Nothing here imports Stripe,
 * notifications, order access, store routes or the storefront.
 */

/** What the sync needs from the supplier registry (module `supplier`, B). */
export type SupplierSettings = {
  id: SupplierId
  currencies: string[]
  capabilities: Pick<
    Capabilities,
    "stock_full_snapshot" | "prices_full_snapshot"
  >
  mapping: Pick<
    MappingConfig,
    | "ordering"
    | "empty_feed_valid"
    | "stock_max_age_minutes"
    | "cost_max_age_minutes"
    | "price_alert_threshold_bp"
    | "stock_mass_zero_threshold_bp"
    | "stock_mass_zero_min_skus"
  >
}

export interface SupplierLookup {
  getSupplier(id: SupplierId): Promise<SupplierSettings | null>
}

/** One supplier variant linked to a Medusa variant (contract 7.1, C). */
export type VariantLink = {
  external_variant_id: string
  variant_id: string
  product_id: string
}

/** `supplier_catalogue` service lookup (AG-004-04 brief, task 3). */
export interface VariantLinkLookup {
  findVariantLinks(
    supplierId: SupplierId,
    externalVariantIds: string[]
  ): Promise<VariantLink[]>
}

/** A Medusa variant as the stock sync sees it. */
export type InventoryVariant = {
  variant_id: string
  /** `product.external_id` of the owning product (`<source>:<id>`). */
  product_external_id: string | null
  items: {
    inventory_item_id: string
    level: number | null
    /** Quantity reserved for open orders at the location (0 without a level). */
    reserved?: number
  }[]
}

export type LevelWrite = {
  inventory_item_id: string
  quantity: number
  /** No level exists yet at the location. */
  create: boolean
}

/** Medusa inventory at the configured import stock location. */
export interface InventoryPort {
  loadVariants(variantIds: string[]): Promise<Map<string, InventoryVariant>>
  /** Writes levels; throws if any write fails (the caller then isolates). */
  setLevels(writes: LevelWrite[]): Promise<void>
  /**
   * Lowers existing levels towards a target, never raises them (supplier
   * outage degrade, IR-W2-217 L2). Under the per inventory item lock that
   * Medusa's own reservations and fulfilments take, it reads level and
   * reserved again and sets the level to max(target, reserved) only when that
   * is below the current level. Absolute writes from an earlier read could
   * otherwise undo a fulfilment or drop below a new reservation. Throws if any
   * write fails (the caller then isolates).
   */
  lowerLevels(lowers: LevelLower[]): Promise<void>
}

export type LevelLower = { inventory_item_id: string; target: number }

/** The level `lowerLevels` writes, or null to leave it (pure, shared by adapters). */
export function loweredLevel(
  current: number,
  reserved: number,
  target: number
): number | null {
  const floor = Math.max(target, reserved)
  return current > floor ? floor : null
}

export type CostStatus = "valid" | "invalid" | "missing" | "stale"

/** A `supplier_offer` row with ISO strings for times. */
export type OfferRow = {
  id: string
  supplier_id: string
  external_variant_id: string
  variant_id: string | null
  product_id: string | null
  stock_state: StockState | null
  stock_quantity: number | null
  stock_source_updated_at: string | null
  stock_source_sequence: string | null
  stock_order_at: string | null
  stock_observed_at: string | null
  stock_run_id: string | null
  /** Ordering key of the newest observation that set the Medusa level. */
  stock_level_sequence: string | null
  stock_level_order_at: string | null
  stock_stale: boolean
  cost_currency: string | null
  cost_amount_minor: string | null
  cost_includes_vat: boolean | null
  cost_source_updated_at: string | null
  cost_source_sequence: string | null
  cost_order_at: string | null
  cost_observed_at: string | null
  cost_run_id: string | null
  previous_cost_amount_minor: string | null
  previous_cost_currency: string | null
  cost_status: CostStatus | null
  /** Reference for cumulative drift alerts: first or last accepted cost (AG8-22). */
  cost_baseline_currency: string | null
  cost_baseline_amount_minor: string | null
  rrp_currency: string | null
  rrp_amount_minor: string | null
}

export type OfferPatch = { id: string } & Partial<Omit<OfferRow, "id">>

export type OfferIdentity = Pick<
  OfferRow,
  "supplier_id" | "external_variant_id" | "variant_id" | "product_id"
>

export type CostHistoryInput = {
  supplier_id: string
  offer_id: string
  external_variant_id: string
  old_currency: string | null
  old_amount_minor: string | null
  new_currency: string
  new_amount_minor: string
  /** Integer basis points as a decimal string; null for a first cost or a currency change. */
  change_bp: string | null
  cost_includes_vat: boolean
  source_updated_at: string | null
  source_sequence: string | null
  run_id: string
  /** `run` (a sync applied it) or `accepted` (an operator accepted a pending change). */
  reason: "run" | "accepted"
}

export type AlertType =
  | "cost_increase"
  | "cost_decrease"
  | "cost_change_over_threshold"
  | "currency_changed"
  | "cost_missing"
  | "cost_invalid"
  | "cost_stale"

export type AlertResolution = "accepted" | "rejected" | "superseded" | "noted"

export type PendingCost = {
  currency: string
  amount_minor: string
  cost_includes_vat: boolean
  rrp_currency: string | null
  rrp_amount_minor: string | null
  source_updated_at: string | null
  source_sequence: string | null
  order_at: string | null
  observed_at: string
  run_id: string
}

export type AlertRow = {
  id: string
  supplier_id: string
  offer_id: string
  external_variant_id: string
  variant_id: string | null
  type: AlertType
  status: "open" | "acknowledged"
  old_currency: string | null
  old_amount_minor: string | null
  new_currency: string | null
  new_amount_minor: string | null
  change_bp: string | null
  /** Set while a suspicious change waits for an operator. */
  pending: PendingCost | null
  code: string | null
  run_id: string | null
  resolution: AlertResolution | null
  acknowledged_at: string | null
  acknowledged_by: string | null
}

export type AlertInput = Omit<
  AlertRow,
  "id" | "status" | "resolution" | "acknowledged_at" | "acknowledged_by"
>

export type AlertPatch = { id: string } & Partial<Omit<AlertRow, "id">>

/** One atomic write set (one transaction in the module service). */
export type OfferCommit = {
  offers: OfferPatch[]
  history: CostHistoryInput[]
  alerts_create: AlertInput[]
  alerts_update: AlertPatch[]
}

/** Persistence of module `supplier_offer`. */
export interface OfferStore {
  listOffers(
    supplierId: SupplierId,
    externalVariantIds?: string[]
  ): Promise<OfferRow[]>
  /** Offers whose `stock_observed_at` / `cost_observed_at` is before `before`. */
  listObservedBefore(
    supplierId: SupplierId,
    domain: "stock" | "cost",
    before: string
  ): Promise<OfferRow[]>
  /** Latest stored ordering time of the supplier's offers in a domain. */
  maxOrderAt(
    supplierId: SupplierId,
    domain: "stock" | "cost"
  ): Promise<string | null>
  /** Creates offers that do not exist yet; tolerates concurrent creators. */
  ensureOffers(identities: OfferIdentity[]): Promise<OfferRow[]>
  listOpenAlerts(offerIds: string[]): Promise<AlertRow[]>
  getAlert(id: string): Promise<AlertRow | null>
  /**
   * One write set in one transaction. An alert update that acknowledges an
   * alert no longer open is dropped; any other update of such an alert
   * makes the whole commit fail.
   */
  commit(changes: OfferCommit): Promise<void>
  /**
   * Operator decision, atomically (security M3). Throws `SyncError`
   * `alert_not_open` or `cost_changed` and writes nothing on a conflict.
   */
  acknowledge(write: AckWrite): Promise<void>
}

export type AckWrite = {
  alert: {
    id: string
    resolution: AlertResolution
    acknowledged_at: string
    acknowledged_by: string
  }
  offer?: {
    patch: OfferPatch
    expect: Pick<
      OfferRow,
      | "cost_currency"
      | "cost_amount_minor"
      | "cost_source_sequence"
      | "cost_order_at"
    >
  }
  history?: CostHistoryInput
}

export type SyncDeps = {
  suppliers: SupplierLookup
  links: VariantLinkLookup
  store: OfferStore
  now?: () => Date
  logger?: SafeLogger
}

/** Product ownership reads (the product's `external_id` per variant). */
export type ProductOwnerLookup = Pick<InventoryPort, "loadVariants">

export type CostSyncDeps = SyncDeps & { owners: ProductOwnerLookup }

/**
 * A held stock feed (B130-08, `stock_mass_zero`): one sync would have set
 * most of a supplier's in-stock SKUs to zero, so nothing was applied. Only
 * counts and a fingerprint of the SKU set are stored (no feed, no PII).
 * `open` waits for an admin; `acknowledged` lets the next feed with the same
 * fingerprint apply; `closed` is final (`resolution` says why).
 */
export type StockHoldStatus = "open" | "acknowledged" | "closed"
export type StockHoldResolution =
  "applied_after_ack" | "applied_repeat_feed" | "superseded"

export type StockHoldRow = {
  id: string
  supplier_id: string
  status: StockHoldStatus
  resolution: StockHoldResolution | null
  /** sha256 (hex) of the sorted external variant ids the feed would zero. */
  fingerprint: string
  /** Run that opened the hold. */
  run_id: string
  previously_in_stock: number
  would_zero: number
  threshold_bp: number
  min_skus: number
  acknowledged_at: string | null
  acknowledged_by: string | null
  closed_run_id: string | null
}

export type StockHoldInput = Pick<
  StockHoldRow,
  | "supplier_id"
  | "fingerprint"
  | "run_id"
  | "previously_in_stock"
  | "would_zero"
  | "threshold_bp"
  | "min_skus"
>

/** Persistence of held stock feeds (module `supplier_offer`). */
export interface StockHoldStore {
  /** The supplier's hold that is `open` or `acknowledged`, if any (at most one). */
  getActiveHold(supplierId: SupplierId): Promise<StockHoldRow | null>
  /**
   * Opens a hold; any other active hold of the supplier is closed as
   * `superseded` in the same transaction. Returns the active hold with the
   * same fingerprint instead when one already exists (idempotent).
   */
  openHold(
    input: StockHoldInput
  ): Promise<{ hold: StockHoldRow; created: boolean }>
  /** Closes an active hold; a hold already closed is left as it is. */
  closeHold(
    id: string,
    resolution: StockHoldResolution,
    runId: string | null
  ): Promise<void>
  getHold(id: string): Promise<StockHoldRow | null>
  /** Throws `SyncError` `hold_not_open` unless the hold is `open`. */
  acknowledgeHold(id: string, actor: string, at: string): Promise<StockHoldRow>
  listHolds(filter: {
    supplier_id?: SupplierId
    status?: StockHoldStatus
    take: number
  }): Promise<StockHoldRow[]>
}

export type StockSyncDeps = SyncDeps & {
  inventory: InventoryPort
  holds: StockHoldStore
}

export { SUPPLIER_SOURCE_PREFIX, supplierSourceId } from "../source-id"
import { supplierSourceId } from "../source-id"

/**
 * True only for products the supplier's own catalogue source created
 * (`external_id = "sup-<supplier id>:..."`). Seed, admin and operator
 * import products (for example `<supplier id>:x`) are never owned.
 */
export const ownedBySupplier = (
  supplierId: string,
  productExternalId: string | null | undefined
) => Boolean(productExternalId?.startsWith(`${supplierSourceId(supplierId)}:`))

/** Thrown before any write when a sync cannot run safely at all. */
export class SyncError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = "SyncError"
    this.code = code
  }
}

export const DEFAULT_STOCK_MAX_AGE_MINUTES = 1440
export const DEFAULT_COST_MAX_AGE_MINUTES = 10080
export const DEFAULT_PRICE_ALERT_THRESHOLD_BP = 1000
/** B130-08: hold a stock feed that zeroes more than 80 % of in-stock SKUs... */
export const DEFAULT_STOCK_MASS_ZERO_THRESHOLD_BP = 8000
/** ...and at least this many of them (tiny catalogues are never held). */
export const DEFAULT_STOCK_MASS_ZERO_MIN_SKUS = 10
