import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SUPPLIER_MODULE } from "../modules/supplier"
import { SUPPLIER_CATALOGUE_MODULE } from "../modules/supplier-catalogue"
import { SUPPLIER_OFFER_MODULE } from "../modules/supplier-offer"
import { DEMO_PRODUCTS } from "./demo-catalogue"

/**
 * Synthetic supplier for rehearsals (B185-11, G6). TEST ONLY: behind
 * `SEED_SYNTHETIC_SUPPLIER=1` (it only touches the `demo-` products, so a
 * production catalogue is never affected), so that routing, the
 * supplier order, tracking import and the supplier cancel path can be run on
 * the local stack. It creates one `active` csv_feed supplier (no feed, no
 * credentials, no network), a product link and variant link per demo variant,
 * and one in-stock offer with a valid cost and an operator-accepted cost
 * baseline (routing checks 0 to 8, lib/order-ops/routing.ts). Idempotent:
 * re-running refreshes the stock observation (so the offer is not stale) and
 * creates nothing new.
 */

export const SYNTHETIC_SUPPLIER_ID = "demo-synthetic"
/** Supplier cost as a share of the demo EUR price (basis points). */
export const SYNTHETIC_COST_BP = 4000
export const SYNTHETIC_STOCK_QUANTITY = 100
/**
 * Cost share (basis points of the price) per demo handle where it differs
 * from SYNTHETIC_COST_BP, so the product finder shows different margins:
 * 30 % margin and 10 % margin (below the 20 % floor).
 */
export const SYNTHETIC_COST_BP_BY_HANDLE: Record<string, number> = {
  "demo-cap": 7000,
  "demo-poster": 9000,
}

export function syntheticSupplierEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.SEED_SYNTHETIC_SUPPLIER === "1"
}

/** Supplier cost in EUR cents for a demo price in EUR (integer maths). */
export function syntheticCostMinor(
  eur: number,
  bp: number = SYNTHETIC_COST_BP
): string {
  return String(Math.round((Math.round(eur * 100) * bp) / 10000))
}

export function syntheticSupplierConfig() {
  return {
    id: SYNTHETIC_SUPPLIER_ID,
    name: "Demo synthetic supplier (test only)",
    integration_type: "csv_feed" as const,
    external_account_ref: null,
    feed: { kind: "upload" as const },
    auth: { method: "none" as const },
    markets: ["NL", "DE"],
    currencies: ["EUR"],
    categories: [],
    capabilities: {
      products: true,
      product_updates: false,
      stock: true,
      stock_full_snapshot: false,
      prices: true,
      prices_full_snapshot: false,
      content: false,
      images: false,
      metadata: false,
    },
    mapping: {
      fields: {
        external_product_id: "product_id",
        external_variant_id: "variant_id",
        sku: "sku",
        cost: "cost",
        cost_currency: "currency",
        stock_state: "stock",
        quantity: "qty",
      },
      decimal_separator: "." as const,
      // Gross, like the demo EUR prices (research never converts VAT bases).
      cost_includes_vat: true,
      ordering: "arrival" as const,
    },
    rate_limit: { requests_per_minute: 1, max_concurrent: 1 },
  }
}

export async function seedSyntheticSupplier(
  container: MedusaContainer,
  count: (k: string) => void
): Promise<{ supplier_id: string; offers: number }> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
    info(m: string): void
  }
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
  const suppliers = container.resolve(SUPPLIER_MODULE) as any
  const catalogue = container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
  const offers = container.resolve(SUPPLIER_OFFER_MODULE) as any

  // 1. Supplier row, then active (configured -> active is an operator step)
  let supplier: any
  try {
    supplier = await suppliers.getSupplier(SYNTHETIC_SUPPLIER_ID)
  } catch {
    supplier = await suppliers.createSupplier(syntheticSupplierConfig())
    count("synthetic_supplier")
  }
  if (supplier.status !== "active") {
    await suppliers.setStatus(SYNTHETIC_SUPPLIER_ID, "active", "operator")
  }

  // 2. Demo variants
  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "handle", "variants.id", "variants.sku"],
    filters: { handle: DEMO_PRODUCTS.map((p) => p.handle) },
  })
  const now = new Date()
  let n = 0
  for (const product of products) {
    const def = DEMO_PRODUCTS.find((p) => p.handle === product.handle)
    if (!def) continue
    const extProduct = `syn-${product.handle}`
    const variants: any[] = []
    for (const v of product.variants ?? []) {
      const vDef = def.variants.find((x) => x.sku === v.sku)
      if (vDef) variants.push({ v, vDef })
    }
    if (!variants.length) continue

    // 3. Product link
    const [pl] = await catalogue.listSupplierProductLinks({
      supplier_id: SYNTHETIC_SUPPLIER_ID,
      external_product_id: extProduct,
    })
    const variantsJson = variants.map(({ v }) => ({
      external_variant_id: `syn-${v.sku}`,
      variant_id: v.id,
      sku: v.sku,
    }))
    let linkId: string
    if (pl) {
      linkId = pl.id
    } else {
      const row = await catalogue.createSupplierProductLinks({
        supplier_id: SYNTHETIC_SUPPLIER_ID,
        external_product_id: extProduct,
        product_id: product.id,
        variants: variantsJson,
        content_hash: null,
        provenance: {},
        data: {},
        last_run_id: "seed-demo-synthetic",
        last_catalogue_import_run_id: null,
        last_result: "applied",
        last_seen_at: now,
        source_updated_at: null,
        quarantine: null,
      })
      linkId = row.id
      count("synthetic_product_link")
    }

    for (const { v, vDef } of variants) {
      const ext = `syn-${v.sku}`
      // 4. Variant link
      const [vl] = await catalogue.listSupplierVariantLinks({
        supplier_id: SYNTHETIC_SUPPLIER_ID,
        external_variant_id: ext,
      })
      if (!vl) {
        await catalogue.createSupplierVariantLinks({
          supplier_id: SYNTHETIC_SUPPLIER_ID,
          external_variant_id: ext,
          link_id: linkId,
          external_product_id: extProduct,
          product_id: product.id,
          variant_id: v.id,
          sku: v.sku,
          gtin14: null,
          brand_mpn: null,
        })
        count("synthetic_variant_link")
      }
      // 5. Offer: fresh stock, valid cost, accepted baseline (approved cost)
      const cost = syntheticCostMinor(
        vDef.price,
        SYNTHETIC_COST_BP_BY_HANDLE[product.handle]
      )
      const fields = {
        variant_id: v.id,
        product_id: product.id,
        stock_state: "in_stock",
        stock_quantity: SYNTHETIC_STOCK_QUANTITY,
        stock_source_updated_at: now,
        stock_order_at: now,
        stock_observed_at: now,
        stock_run_id: "seed-demo-synthetic",
        stock_stale: false,
        cost_currency: "EUR",
        cost_amount_minor: cost,
        cost_includes_vat: true,
        cost_source_updated_at: now,
        cost_order_at: now,
        cost_observed_at: now,
        cost_run_id: "seed-demo-synthetic",
        cost_status: "valid",
        cost_baseline_currency: "EUR",
        cost_baseline_amount_minor: cost,
      }
      const [offer] = await offers.listSupplierOffers({
        supplier_id: SYNTHETIC_SUPPLIER_ID,
        external_variant_id: ext,
      })
      if (offer) {
        await offers.updateSupplierOffers({ id: offer.id, ...fields })
      } else {
        await offers.createSupplierOffers({
          supplier_id: SYNTHETIC_SUPPLIER_ID,
          external_variant_id: ext,
          ...fields,
        })
        count("synthetic_offer")
      }
      n++
    }
  }
  logger.info(
    `[seed-demo] synthetic supplier ${SYNTHETIC_SUPPLIER_ID}: ${n} offers (TEST ONLY)`
  )
  return { supplier_id: SYNTHETIC_SUPPLIER_ID, offers: n }
}
