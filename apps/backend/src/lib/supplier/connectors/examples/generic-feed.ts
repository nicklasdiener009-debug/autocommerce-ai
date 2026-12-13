import type { SupplierConfig } from "../../contract"

/**
 * Generic feed adapter (B148-02) for the SYNTHETIC supplier "generic-test":
 * a CSV or XML file with one row/element per sellable item is adapter =
 * configuration only. Columns (CSV) or element paths (XML) map to the
 * canonical fields sku, title, price (rrp), cost, stock (quantity), image
 * and ean (gtin). Sample files: src/scripts/supplier-samples/generic-feed.*.
 * Onboarding: docs/operations/supplier-onboarding.md.
 */

/** Canonical field -> CSV column. */
export const GENERIC_CSV_FIELDS = {
  external_product_id: "sku",
  external_variant_id: "sku",
  sku: "sku",
  "title.de-DE": "title",
  rrp: "price",
  rrp_currency: "currency",
  cost: "cost",
  cost_currency: "currency",
  quantity: "stock",
  images: "image",
  gtin: "ean",
  source_updated_at: "updated_at",
} as const

/** Canonical field -> XML path (from the root element; `@x` = attribute). */
export const GENERIC_XML_FIELDS = {
  "@items": "catalog.product",
  "@generated_at": "catalog.@generated",
  external_product_id: "sku",
  external_variant_id: "sku",
  sku: "sku",
  "title.de-DE": "title",
  rrp: "price",
  rrp_currency: "cost.@currency",
  cost: "cost.#text",
  cost_currency: "cost.@currency",
  quantity: "stock",
  images: "image",
  gtin: "@ean",
  source_updated_at: "updated_at",
} as const

export function genericFeedSupplier(
  kind: "csv_feed" | "xml_feed",
  overrides: Partial<SupplierConfig> = {}
): SupplierConfig {
  return {
    id: kind === "csv_feed" ? "generic-csv" : "generic-xml",
    name: "Generic feed (TEST)",
    integration_type: kind,
    status: "configured",
    feed: { kind: "upload" },
    auth: { method: "none" },
    markets: ["nl"],
    currencies: ["EUR"],
    categories: [],
    capabilities: {
      products: true,
      product_updates: false,
      stock: true,
      stock_full_snapshot: true,
      prices: true,
      prices_full_snapshot: true,
      content: true,
      images: true,
      metadata: false,
    },
    mapping: {
      fields: {
        ...(kind === "csv_feed" ? GENERIC_CSV_FIELDS : GENERIC_XML_FIELDS),
      },
      content_locale: "de-DE",
      decimal_separator: ",",
      thousands_separator: "",
      cost_includes_vat: false,
      ordering: "source_timestamp",
      price_alert_threshold_bp: 2000,
    },
    rate_limit: { requests_per_minute: 60, max_concurrent: 1 },
    schedule: {},
    health: "unknown",
    last_attempted_sync_at: {},
    last_successful_sync_at: {},
    ...overrides,
  }
}
