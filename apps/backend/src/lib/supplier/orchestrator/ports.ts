import type { MedusaContainer } from "@medusajs/framework/types"
import type {
  Attribute,
  CatalogueSync,
  ConnectorContext,
  CostSync,
  FieldGroup,
  FieldProvenance,
  Money,
  PriceSource,
  ProductSource,
  ProductUpdateSource,
  RecordMapper,
  SafeLogger,
  StockSource,
  StockState,
  StockSync,
  SupplierConfig,
  SupplierConnector,
  SupplierHealth,
  SupplierId,
  SupplierStatus,
  SyncDomain,
} from "../contract"

/**
 * What the orchestrator, scheduler and admin routes (workstream E) need from
 * the other pipeline layers (supplier-pipeline.md section 2): the registry
 * (B), connectors and mappers (B), catalogue mapping and links (C), stock and
 * cost sync and offers (D). E talks to them only through these ports, so E
 * imports none of their files and none of Stripe, notifications, order access
 * or the storefront.
 *
 * The ports object is resolved from the container under
 * `SUPPLIER_PIPELINE_PORTS`. The wiring of the real B/C/D implementations is
 * registered there once their PRs are merged (AG-004-06 report: "wiring");
 * tests register fakes. Without a registration every call fails with
 * `PipelineNotWiredError`, which the admin routes answer with 503.
 */

export const SUPPLIER_PIPELINE_PORTS = "supplierPipelinePorts"

export class PipelineNotWiredError extends Error {
  readonly code = "pipeline_not_wired"
  constructor(part: string) {
    super(`supplier pipeline part "${part}" is not wired`)
    this.name = "PipelineNotWiredError"
  }
}

/** Registry (module `supplier`, B), section 3. */
export interface SupplierRegistryPort {
  getSupplier(id: SupplierId): Promise<SupplierConfig | null>
  listSuppliers(filter?: {
    status?: SupplierStatus[]
  }): Promise<SupplierConfig[]>
  /** Strict validation is the registry's; invalid input throws `RegistryInputError`. */
  createSupplier(input: unknown): Promise<SupplierConfig>
  updateSupplier(id: SupplierId, input: unknown): Promise<SupplierConfig>
  /** `orchestrator` only for its own active/failing moves (section 3). */
  setStatus(
    id: SupplierId,
    status: SupplierStatus,
    actor?: "operator" | "orchestrator"
  ): Promise<SupplierConfig>
  recordSyncAttempt(
    id: SupplierId,
    domain: SyncDomain,
    attempt: { attempted_at: Date; succeeded: boolean; health: SupplierHealth }
  ): Promise<void>
  /** Which `*_ref` names are set in the environment; never values. */
  secretStatus(
    config: SupplierConfig
  ): Record<string, boolean> | Promise<Record<string, boolean>>
}

/** A registry write was rejected by its schema (answered 400). */
export class RegistryInputError extends Error {
  readonly code = "invalid_request"
  constructor(message: string) {
    super(message)
    this.name = "RegistryInputError"
  }
}

/** A request that cannot be served, with the status the admin answers. */
export class SyncRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 404 | 409 | 503
  ) {
    super(message)
    this.name = "SyncRequestError"
  }
}

export type Connector = SupplierConnector &
  Partial<ProductSource & ProductUpdateSource & StockSource & PriceSource>

/** Read view of a `supplier_product_link` row (C, section 7.1). */
export type LinkView = {
  id: string
  supplier_id: SupplierId
  external_product_id: string
  product_id: string | null
  variants: {
    external_variant_id: string
    variant_id?: string | null
    sku?: string | null
    gtin?: string | null
    mpn?: string | null
    raw_identifiers?: Record<string, string> | null
  }[]
  brand?: string | null
  category_ref?: string | null
  attributes?: Attribute[] | null
  provenance: Partial<Record<FieldGroup, FieldProvenance>>
  last_run_id?: string | null
  last_seen_at?: string | null
  quarantine?: string[] | null
}

export type MatchCandidateView = {
  id: string
  kind: "same_gtin" | "same_brand_mpn"
  link_ids: [string, string]
  status: "proposed" | "confirmed_same" | "different" | "ignored"
  created_at?: string
}

export type MatchDecision = "confirmed_same" | "different" | "ignored"

/** Identity and links (module `supplier_catalogue`, C). */
export interface LinkPort {
  listLinks(
    supplierId: SupplierId | null,
    page: { skip: number; take: number }
  ): Promise<LinkView[]>
  getLink(linkId: string): Promise<LinkView | null>
  listMatchCandidates(filter: {
    status?: MatchCandidateView["status"]
    take: number
  }): Promise<MatchCandidateView[]>
  /** Records the operator decision only; never merges anything. */
  decideMatchCandidate(
    id: string,
    decision: MatchDecision,
    by: { actor_id: string }
  ): Promise<MatchCandidateView | null>
}

/** Read view of a `supplier_offer` row (D, sections 8 and 9). */
export type OfferView = {
  supplier_id: SupplierId
  external_variant_id: string
  variant_id?: string | null
  stock_state?: StockState | null
  quantity?: number | null
  stock_observed_at?: string | null
  stock_stale?: boolean | null
  cost?: Money | null
  cost_includes_vat?: boolean | null
  cost_status?: "valid" | "invalid" | "missing" | "stale" | null
  cost_observed_at?: string | null
  rrp?: Money | null
}

export type CostHistorySummary = {
  changes: number
  last_change_at: string | null
  min_amount_minor: string | null
  max_amount_minor: string | null
  currency: string | null
}

export type PriceAlertView = {
  id: string
  supplier_id: SupplierId
  external_variant_id: string
  type: string
  status: "open" | "acknowledged"
  pending_cost?: Money | null
  current_cost?: Money | null
  change_bp?: number | null
  created_at?: string
}

/** Offers, cost history and alerts (module `supplier_offer`, D). */
export interface OfferPort {
  listOffers(
    supplierId: SupplierId,
    externalVariantIds?: string[]
  ): Promise<OfferView[]>
  costHistorySummary(
    supplierId: SupplierId,
    externalVariantIds: string[]
  ): Promise<Record<string, CostHistorySummary>>
  listPriceAlerts(filter: {
    status?: "open" | "acknowledged"
    supplier_id?: SupplierId
    take: number
  }): Promise<PriceAlertView[]>
  /** `accept` makes the pending cost current, `reject` keeps the current one. */
  acknowledgePriceAlert(
    id: string,
    decision: "accept" | "reject",
    actor: string
  ): Promise<PriceAlertView | null>
  /** Held stock feeds (B130-08 `stock_mass_zero`), newest first. */
  listStockHolds(filter: {
    status?: StockHoldView["status"]
    supplier_id?: SupplierId
    take: number
  }): Promise<StockHoldView[]>
  /** Acknowledges an open hold; the next identical stock feed then applies. */
  acknowledgeStockHold(id: string, actor: string): Promise<StockHoldView | null>
}

/** A held stock feed: counts and ids only, no feed content. */
export type StockHoldView = {
  id: string
  supplier_id: SupplierId
  type: "stock_mass_zero"
  status: "open" | "acknowledged" | "closed"
  resolution: string | null
  run_id: string
  previously_in_stock: number
  would_zero: number
  threshold_bp: number
  min_skus: number
  acknowledged_at: string | null
  acknowledged_by: string | null
  closed_run_id: string | null
  created_at?: string
}

/** Medusa product facts used by the quality score (read only). */
export type ProductContentView = {
  product_id: string
  de: { title?: string | null; description?: string | null }
  nl: { title?: string | null; description?: string | null }
  images: number
}

export interface ProductContentPort {
  contentOf(productIds: string[]): Promise<Map<string, ProductContentView>>
}

export type SupplierPipelinePorts = {
  registry: SupplierRegistryPort
  connectorFor(config: SupplierConfig): Connector
  /**
   * Per-run connector context with the supplier's own rate limiter, the
   * supplier-bound secret resolver and the run's AbortSignal (B's
   * `createConnectorContext`, security review M1). There is no shared
   * fallback: unwired, every run and validation fails with
   * `pipeline_not_wired`.
   */
  connectorContext(input: {
    supplier: SupplierConfig
    logger: SafeLogger
    signal: AbortSignal
    now(): Date
    run_id: string
    upload?: string
  }): ConnectorContext
  mapperFor(config: SupplierConfig): RecordMapper
  catalogue: CatalogueSync
  stock: StockSync
  cost: CostSync
  links: LinkPort
  offers: OfferPort
  content: ProductContentPort
}

/** Every port fails with `PipelineNotWiredError` (no registration yet). */
export function unwiredPorts(
  overrides: Partial<SupplierPipelinePorts> = {}
): SupplierPipelinePorts {
  const unwired = (part: string) =>
    new Proxy(
      {},
      {
        get: (_t, prop) =>
          prop === "then"
            ? undefined
            : () => {
                throw new PipelineNotWiredError(part)
              },
      }
    )
  return {
    registry: unwired("registry") as SupplierRegistryPort,
    connectorFor: () => {
      throw new PipelineNotWiredError("connectors")
    },
    mapperFor: () => {
      throw new PipelineNotWiredError("mapper")
    },
    connectorContext: () => {
      throw new PipelineNotWiredError("connector_context")
    },
    catalogue: unwired("catalogue") as CatalogueSync,
    stock: unwired("stock") as StockSync,
    cost: unwired("cost") as CostSync,
    links: unwired("links") as LinkPort,
    offers: unwired("offers") as OfferPort,
    content: unwired("content") as ProductContentPort,
    ...overrides,
  }
}
