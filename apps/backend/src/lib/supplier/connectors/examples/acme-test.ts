import type { SupplierConfig } from "../../contract"

/**
 * Example adapter for the SYNTHETIC supplier "acme-test" (no real supplier).
 * It shows the whole adapter surface: for a supplier whose API is ordinary
 * JSON over https, an adapter is configuration only (generic `rest_api`
 * connector + generic RecordMapper). Its controlled test server is
 * integration-tests/fixtures/supplier-server.ts; sample feeds are in
 * src/scripts/supplier-samples/. See docs/architecture/supplier-connectors.md.
 */

export const ACME_MAPPING_FIELDS = {
  "@items": "data",
  "@variants": "variants",
  "@generated_at": "generated_at",
  external_product_id: "product_id",
  brand: "brand",
  "title.de-DE": "name_de",
  "title.nl-NL": "name_nl",
  "description.de-DE": "description_de",
  category_ref: "category",
  images: "images",
  attributes: "specs",
  source_updated_at: "updated_at",
  external_variant_id: "variant_id",
  sku: "sku",
  gtin: "ean",
  "option.Größe": "size",
  cost: "net_price",
  cost_currency: "currency",
  stock_state: "availability",
  quantity: "qty",
} as const

/** Stock and price endpoints are flat lists of variant rows. */
const ACME_STOCK_PRICE_FIELDS = {
  external_variant_id: "variant_id",
  stock_state: "availability",
  quantity: "qty",
  cost: "net_price",
  cost_currency: "currency",
  source_updated_at: "updated_at",
}

export function acmeTestSupplier(
  baseUrl: string,
  overrides: Partial<SupplierConfig> = {}
): SupplierConfig {
  return {
    id: "acme-test",
    name: "Acme Test (synthetic)",
    integration_type: "rest_api",
    status: "active",
    external_account_ref: null,
    feed: { kind: "upload" },
    auth: {
      method: "api_key_header",
      header: "X-Api-Key",
      secret_ref: "SUPPLIER_ACME_TEST__API_KEY",
    },
    markets: ["DE", "NL"],
    currencies: ["EUR"],
    categories: [],
    capabilities: {
      products: true,
      product_updates: true,
      stock: true,
      stock_full_snapshot: true,
      prices: true,
      prices_full_snapshot: false,
      content: true,
      images: true,
      metadata: false,
    },
    mapping: {
      fields: { ...ACME_MAPPING_FIELDS },
      decimal_separator: ",",
      cost_includes_vat: false,
      stock_states: {
        "auf Lager": "in_stock",
        "nicht verfügbar": "out_of_stock",
      },
      attribute_keys: { Material: "material", Gewicht: "weight" },
      ordering: "source_timestamp",
      rest: {
        base_url: baseUrl,
        products_path: "/v1/products",
        updates_path: "/v1/updates",
        stock_path: "/v1/stock",
        prices_path: "/v1/prices",
        items_path: "data",
        pagination: {
          type: "page",
          param: "page",
          size_param: "limit",
          size: 2,
        },
        updated_since_param: "changed_since",
      },
    },
    rate_limit: { requests_per_minute: 600, max_concurrent: 2 },
    schedule: {},
    health: "unknown",
    last_attempted_sync_at: {},
    last_successful_sync_at: {},
    ...overrides,
  }
}

/** Mapping for the flat stock/price endpoints (same supplier, separate field set). */
export function acmeStockPriceSupplier(baseUrl: string): SupplierConfig {
  const s = acmeTestSupplier(baseUrl)
  return {
    ...s,
    mapping: {
      ...s.mapping,
      fields: { "@items": "data", ...ACME_STOCK_PRICE_FIELDS },
    },
  }
}
