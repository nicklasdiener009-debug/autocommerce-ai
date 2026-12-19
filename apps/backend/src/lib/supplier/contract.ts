/**
 * Shared types of the supplier pipeline (docs/architecture/supplier-pipeline.md).
 * Types and constants only: no runtime dependencies, no I/O. Every PROMPT-004
 * workstream builds against these; only the CEO changes them.
 */

// ---------------------------------------------------------------- identifiers

/**
 * 2..36 characters, so the catalogue source id `sup-<supplier id>` stays within
 * 40 (contract v1.3, security M4); no "--" and no trailing "-" (AG8-33).
 */
export const SUPPLIER_ID = /^(?!.*--)[a-z0-9][a-z0-9-]{0,34}[a-z0-9]$/
/** Same pattern as catalogue `external_id`. */
export const EXTERNAL_RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
/** Environment variable names that may hold supplier secrets. */
export const SECRET_REF = /^SUPPLIER_[A-Z0-9_]{1,60}$/

export type SupplierId = string

// ------------------------------------------------------------------- registry

export type IntegrationType = "csv_feed" | "json_feed" | "rest_api"

export type SupplierStatus =
  "configured" | "active" | "paused" | "failing" | "disabled"

/** Statuses the scheduler synchronises automatically. */
export const SCHEDULABLE_STATUSES: readonly SupplierStatus[] = [
  "active",
  "failing",
]
/** Statuses that allow a manual run (paused: validation-only runs only). */
export const MANUAL_RUN_STATUSES: readonly SupplierStatus[] = [
  "active",
  "failing",
  "paused",
]

export type SupplierHealth = "healthy" | "degraded" | "failing" | "unknown"

export type SyncDomain = "catalogue" | "stock" | "cost"

export type FeedConfig =
  | { kind: "upload" }
  | { kind: "file"; path: string }
  | { kind: "https"; url: string }

export type AuthConfig =
  | { method: "none" }
  | { method: "api_key_header"; header: string; secret_ref: string }
  | { method: "bearer"; secret_ref: string }
  | { method: "basic"; username_ref: string; secret_ref: string }

export type Capabilities = {
  products: boolean
  product_updates: boolean
  stock: boolean
  /** The stock feed is a complete snapshot (enables full reconciliation). */
  stock_full_snapshot: boolean
  prices: boolean
  /** The price feed is a complete snapshot (enables `cost_missing`). */
  prices_full_snapshot: boolean
  content: boolean
  images: boolean
  metadata: boolean
}

export type Pagination =
  | { type: "none" }
  | { type: "page"; param: string; size_param?: string; size?: number }
  | { type: "offset"; param: string; size_param: string; size: number }
  | { type: "cursor"; param: string; cursor_path: string }
  | { type: "link"; next_path: string }

export type RestConfig = {
  base_url: string
  products_path?: string
  updates_path?: string
  stock_path?: string
  prices_path?: string
  items_path: string
  pagination: Pagination
  updated_since_param?: string
  timeout_ms?: number
  max_pages?: number
  max_items?: number
}

/**
 * How update order is decided (supplier-pipeline.md section 8), strongest first.
 * `arrival` is the weakest, documented fallback.
 */
export type OrderingMode =
  "source_sequence" | "source_timestamp" | "feed_timestamp" | "arrival"

export type MappingConfig = {
  /** Field path (JSON/REST, dot notation) or column name (CSV) per canonical field. */
  fields: Record<string, string>
  /** Locale of supplied content when the feed has one language. */
  content_locale?: "de-DE" | "nl-NL"
  decimal_separator: "." | ","
  thousands_separator?: "" | "." | "," | " "
  cost_includes_vat: boolean
  /** Supplier availability words to stock states. */
  stock_states?: Record<string, StockState>
  /** Supplier attribute names to canonical keys. */
  attribute_keys?: Record<string, string>
  ordering: OrderingMode
  /** An empty stock or price feed is a valid state (default false). */
  empty_feed_valid?: boolean
  stock_max_age_minutes?: number
  cost_max_age_minutes?: number
  price_alert_threshold_bp?: number
  /**
   * B130-08 stock_mass_zero guard: a stock sync that would set more than
   * this share (basis points, default 8000) of the supplier's in-stock SKUs
   * to zero, and at least `stock_mass_zero_min_skus` (default 10) of them,
   * is held for an admin. 10000 disables the share check.
   */
  stock_mass_zero_threshold_bp?: number
  stock_mass_zero_min_skus?: number
  quarantine_fail_ratio?: number
  rest?: RestConfig
}

export type RateLimitConfig = {
  requests_per_minute: number
  max_concurrent: number
}

export type ScheduleConfig = Partial<
  Record<SyncDomain, { every_minutes: number }>
>

/** Where a customer returns goods for a supplier (B169-09); plain text. */
export type ReturnInfo = {
  name: string
  address_line1: string
  address_line2?: string
  postal_code: string
  city: string
  country_code: string
  note?: string
  contact?: string
  rma_reference_pattern?: string
}

export type SupplierConfig = {
  id: SupplierId
  name: string
  integration_type: IntegrationType
  status: SupplierStatus
  external_account_ref?: string | null
  feed: FeedConfig
  auth: AuthConfig
  markets: string[]
  currencies: string[]
  categories: string[]
  capabilities: Capabilities
  mapping: MappingConfig
  rate_limit: RateLimitConfig
  schedule: ScheduleConfig
  return_info?: ReturnInfo | null
  health: SupplierHealth
  last_attempted_sync_at: Partial<Record<SyncDomain, string>>
  last_successful_sync_at: Partial<Record<SyncDomain, string>>
  created_at?: string
  updated_at?: string
}

// ----------------------------------------------------------------- canonical

export type Locale = "de-DE" | "nl-NL"

/** Integer minor units as a decimal string (no floats), ISO 4217 currency. */
export type Money = { currency: string; amount_minor: string }

export type StockState =
  | "in_stock"
  | "out_of_stock"
  | "backordered"
  | "preorder"
  | "discontinued"
  | "unknown"

export type ValidationStatus = "valid" | "normalised" | "rejected"

export type FieldProvenance = {
  supplier_id: SupplierId
  external_record_id: string
  /** JSON path or CSV column the value came from. */
  source_path: string
  run_id: string
  observed_at: string
  source_updated_at?: string
  status: ValidationStatus
  /** Original value when normalisation changed it (bounded, text only). */
  original?: string
}

export type FieldGroup =
  | "identity"
  | "content"
  | "attributes"
  | "images"
  | "category"
  | "cost"
  | "rrp"
  | "stock"
  | "shipping"

export type Attribute = {
  /** size | colour | material | weight | length | width | height | model | manufacturer | spec:<slug> */
  key: string
  value: string
  unit?: "g" | "mm" | "ml"
  original: string
}

export type LocalisedContent = {
  title: string
  subtitle?: string
  description?: string
}

export type CanonicalVariant = {
  external_variant_id: string
  sku?: string
  gtin?: string
  mpn?: string
  title?: Partial<Record<Locale, string>>
  /** Option name (de-DE) to value (de-DE), e.g. { "Größe": "M" }. */
  options?: Record<string, string>
  attributes: Attribute[]
  cost?: Money
  rrp?: Money
  stock_state: StockState
  quantity?: number
  /** Identifiers that failed validation, kept for research, never matched on. */
  raw_identifiers?: Record<string, string>
}

export type CanonicalProduct = {
  supplier_id: SupplierId
  external_product_id: string
  brand?: string
  manufacturer?: string
  category_ref?: string
  content: Partial<Record<Locale, LocalisedContent>>
  attributes: Attribute[]
  images: string[]
  shipping?: {
    weight_g?: number
    lead_time_days?: number
    origin_country?: string
  }
  variants: CanonicalVariant[]
  source_updated_at?: string
  source_sequence?: string
  observed_at: string
  run_id: string
  provenance: Partial<Record<FieldGroup, FieldProvenance>>
}

export type StockObservation = {
  supplier_id: SupplierId
  external_variant_id: string
  stock_state: StockState
  quantity?: number
  source_updated_at?: string
  source_sequence?: string
  observed_at: string
  run_id: string
}

export type CostObservation = {
  supplier_id: SupplierId
  external_variant_id: string
  cost: Money
  rrp?: Money
  cost_includes_vat: boolean
  source_updated_at?: string
  source_sequence?: string
  observed_at: string
  run_id: string
}

export type QuarantineCode =
  | "parse_error"
  | "schema_invalid"
  | "invalid_encoding"
  | "missing_required"
  | "missing_base_locale"
  | "invalid_identifier"
  | "duplicate_external_id"
  | "duplicate_sku"
  | "invalid_currency"
  | "invalid_amount"
  | "invalid_quantity"
  | "conflicting_stock"
  | "image_not_allowed"
  | "too_long"
  | "pipeline_not_wired"

export type QuarantinedRecord = {
  supplier_id: SupplierId
  external_record_id?: string
  /** Position in the feed (1-based record or CSV line). */
  position?: number
  errors: { code: QuarantineCode; path: string; message: string }[]
}

// ---------------------------------------------------------------- connectors

export type ConnectorErrorCode =
  | "auth_failed"
  | "auth_secret_missing"
  | "rate_limited"
  | "timeout"
  | "unavailable"
  | "invalid_response"
  | "too_large"
  | "host_not_allowed"
  | "redirect_blocked"
  | "pagination_limit"
  | "capability_missing"
  | "parse_error"
  | "config_invalid"
  | "empty_feed"

export const RETRYABLE_CONNECTOR_ERRORS: readonly ConnectorErrorCode[] = [
  "rate_limited",
  "timeout",
  "unavailable",
]

export class ConnectorError extends Error {
  readonly code: ConnectorErrorCode
  readonly retryable: boolean
  readonly status?: number
  readonly retry_after_s?: number
  constructor(
    code: ConnectorErrorCode,
    message: string,
    opts: { status?: number; retry_after_s?: number } = {}
  ) {
    super(message)
    this.name = "ConnectorError"
    this.code = code
    this.retryable = RETRYABLE_CONNECTOR_ERRORS.includes(code)
    this.status = opts.status
    this.retry_after_s = opts.retry_after_s
  }
}

export type Checkpoint = {
  cursor?: string
  /** ISO time for `updated_since` style incremental fetches. */
  since?: string
  sequence?: string
  run_id: string
}

/** A raw record exactly as the supplier sent it (already parsed from CSV/JSON). */
export type RawRecord = {
  position: number
  data: Record<string, unknown>
}

export type Page<T> = {
  items: T[]
  next_cursor?: string
  /** Checkpoint to persist once this page is fully applied. */
  checkpoint?: Checkpoint
  /** Supplier-declared generation time of the feed, if any. */
  feed_generated_at?: string
}

export type SafeLogger = {
  /** Codes, counts and IDs only: never URLs with queries, headers, bodies or secrets. */
  info(code: string, fields?: Record<string, string | number | boolean>): void
  warn(code: string, fields?: Record<string, string | number | boolean>): void
}

export type HttpRequest = {
  url: string
  method?: "GET"
  headers?: Record<string, string>
  timeout_ms?: number
  max_bytes?: number
}

export type HttpResponse = {
  status: number
  headers: Record<string, string>
  body: string
  /** Final URL after allowed same-host redirects. */
  url: string
}

/** The only outbound HTTP the pipeline uses (supplier-pipeline.md section 5.1). */
export type SafeHttpClient = {
  get(req: HttpRequest, allowList: "api" | "feed"): Promise<HttpResponse>
}

export type ConnectorContext = {
  supplier: SupplierConfig
  resolveSecret(ref: string): string
  http: SafeHttpClient
  logger: SafeLogger
  signal: AbortSignal
  now(): Date
  run_id: string
  /** Content of an uploaded feed (feed.kind = "upload"). */
  upload?: string
}

export type ConnectionCheck = {
  ok: boolean
  code?: ConnectorErrorCode
  message?: string
  capabilities: Capabilities
}

export interface SupplierConnector {
  readonly type: IntegrationType
  capabilities(): Capabilities
  validateConnection(ctx: ConnectorContext): Promise<ConnectionCheck>
}

export interface ProductSource {
  fetchProducts(
    ctx: ConnectorContext,
    cursor?: string
  ): Promise<Page<RawRecord>>
}
export interface ProductUpdateSource {
  fetchProductUpdates(
    ctx: ConnectorContext,
    since: Checkpoint
  ): Promise<Page<RawRecord>>
}
export interface StockSource {
  fetchStock(ctx: ConnectorContext, cursor?: string): Promise<Page<RawRecord>>
}
export interface PriceSource {
  fetchPrices(ctx: ConnectorContext, cursor?: string): Promise<Page<RawRecord>>
}
export interface MetadataSource {
  fetchProductMetadata(
    ctx: ConnectorContext,
    externalProductIds: string[]
  ): Promise<RawRecord[]>
}

export const hasProductSource = (c: object): c is ProductSource =>
  typeof (c as ProductSource).fetchProducts === "function"
export const hasProductUpdateSource = (c: object): c is ProductUpdateSource =>
  typeof (c as ProductUpdateSource).fetchProductUpdates === "function"
export const hasStockSource = (c: object): c is StockSource =>
  typeof (c as StockSource).fetchStock === "function"
export const hasPriceSource = (c: object): c is PriceSource =>
  typeof (c as PriceSource).fetchPrices === "function"

/** Raw record → canonical candidate (or quarantine), driven by MappingConfig. */
export type MapResult<T> =
  | { ok: true; value: T; warnings: string[] }
  | { ok: false; quarantine: QuarantinedRecord }

export interface RecordMapper {
  product(raw: RawRecord, ctx: MapContext): MapResult<CanonicalProduct>
  stock(raw: RawRecord, ctx: MapContext): MapResult<StockObservation>
  cost(raw: RawRecord, ctx: MapContext): MapResult<CostObservation>
}

export type MapContext = {
  supplier: SupplierConfig
  run_id: string
  observed_at: string
}

// ------------------------------------------------------------- orchestration

export type RunTrigger = "manual" | "scheduled"

export type RunKind =
  | "full_import"
  | "incremental"
  | "stock_only"
  | "price_only"
  | "validation_only"
  | "recovery"

export const KIND_DOMAIN: Record<
  Exclude<RunKind, "validation_only" | "recovery">,
  SyncDomain
> = {
  full_import: "catalogue",
  incremental: "catalogue",
  stock_only: "stock",
  price_only: "cost",
}

export type RunStatus =
  "queued" | "running" | "succeeded" | "partial" | "failed" | "cancelled"

export type RunCounts = {
  fetched: number
  valid: number
  quarantined: number
  applied: number
  unchanged: number
  stale: number
  failed: number
}

export type SyncRunReport = {
  id: string
  supplier_id: SupplierId
  domain: SyncDomain
  kind: RunKind
  trigger: RunTrigger
  status: RunStatus
  started_at: string
  finished_at?: string
  attempt: number
  checkpoint_in?: Checkpoint
  checkpoint_out?: Checkpoint
  counts: RunCounts
  /** Error codes with counts, e.g. { timeout: 1, invalid_quantity: 3 }. */
  error_summary: Record<string, number>
  source_meta: {
    feed_sha256?: string
    pages?: number
    feed_generated_at?: string
  }
  catalogue_import_run_id?: string
  quarantine: QuarantinedRecord[]
}

/** Result of applying one domain batch (stock or cost), per observation. */
export type ApplyOutcome =
  | "applied"
  | "unchanged"
  | "stale_update"
  | "not_linked"
  | "rejected"
  | "pending_review"
  | "failed"

export type ApplyResult = {
  external_variant_id: string
  outcome: ApplyOutcome
  code?: string
}

/** Stock domain service (D), used by the orchestrator (E). */
export interface StockSync {
  applyStock(
    supplierId: SupplierId,
    observations: StockObservation[],
    opts: {
      mode: "incremental" | "full_reconciliation"
      run_id: string
      complete_snapshot: boolean
      /** Feed generation time (ISO 8601), needed by ordering "feed_timestamp" (contract v1.2, D2). */
      feed_generated_at?: string
      /** Run start time (ISO 8601), needed by ordering "arrival" (contract v1.2, D2). */
      run_started_at?: string
    }
  ): Promise<ApplyResult[]>
  markStale(supplierId: SupplierId, now: Date): Promise<number>
}

/** Cost domain service (D), used by the orchestrator (E). */
export interface CostSync {
  applyCosts(
    supplierId: SupplierId,
    observations: CostObservation[],
    opts: {
      run_id: string
      complete_snapshot: boolean
      feed_generated_at?: string
      run_started_at?: string
    }
  ): Promise<ApplyResult[]>
  markStale(supplierId: SupplierId, now: Date): Promise<number>
}

/** Catalogue domain (C), used by the orchestrator (E). */
export interface CatalogueSync {
  applyProducts(
    supplierId: SupplierId,
    products: CanonicalProduct[],
    opts: { run_id: string; apply: boolean; confirm_updates: boolean }
  ): Promise<{
    catalogue_import_run_id: string
    status: "completed" | "partial" | "failed"
    counts: Record<string, number>
    quarantine: QuarantinedRecord[]
  }>
}

export type ReliabilityEventType =
  | "run_succeeded"
  | "run_partial"
  | "run_failed"
  | "auth_failed"
  | "rate_limited"
  | "timeout"
  | "unavailable"
  | "invalid_response"
  | "stale_feed"
