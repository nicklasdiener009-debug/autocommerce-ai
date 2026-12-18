import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  COMMERCE_ANALYTICS_MODULE,
  type CommerceAnalyticsModuleService,
} from "../../../modules/commerce-analytics"
import { FINANCE_LEDGER_MODULE } from "../../../modules/finance-ledger"
import { PRODUCT_VALIDATION_MODULE } from "../../../modules/product-validation"
import { SUPPLIER_CATALOGUE_MODULE } from "../../../modules/supplier-catalogue"
import { SUPPLIER_OFFER_MODULE } from "../../../modules/supplier-offer"
import { MAX_ORDER_LINES, periodTooLarge } from "./errors"
import type { MeasurementSource, RawOrder } from "./ports"

/**
 * Wiring of `MeasurementSource` to Medusa and our modules (the finance
 * ledger for chargebacks, resolved here in the app container). Read calls only;
 * the order read asks for lines, tax rates and payments, never for an
 * address, email or customer.
 */

export const ORDER_FIELDS = [
  "id",
  "sales_channel_id",
  "region_id",
  "currency_code",
  // An order-level total must be asked for, or query.graph returns no
  // `items.total` (seen on a real database by AG-008-04).
  "total",
  "shipping_total",
  "shipping_methods.id",
  "shipping_methods.total",
  "shipping_methods.tax_total",
  "shipping_methods.tax_lines.rate",
  "items.id",
  "items.product_id",
  "items.variant_id",
  "items.quantity",
  "items.total",
  "items.tax_lines.rate",
  "payment_collections.status",
  "payment_collections.payments.provider_id",
  "payment_collections.payments.captured_at",
  "payment_collections.payments.amount",
]

/** Orders per `query.graph` page. */
const PAGE = 100
/** Most IDs bound in one list call. */
const CHUNK = 500

const ALL = { take: null }

async function chunked<T>(
  ids: string[],
  read: (chunk: string[]) => Promise<T[]>
): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += CHUNK)
    out.push(...(await read(ids.slice(i, i + CHUNK))))
  return out
}

export function containerMeasurementSource(
  container: MedusaContainer
): MeasurementSource {
  const r = (k: string) => container.resolve(k) as any
  const analytics = () =>
    container.resolve<CommerceAnalyticsModuleService>(COMMERCE_ANALYTICS_MODULE)

  return {
    async regions() {
      const rows = await r(Modules.REGION).listRegions(
        {},
        { ...ALL, relations: ["countries"] }
      )
      return rows.map((x: any) => ({
        id: x.id,
        currency_code: String(x.currency_code).toLowerCase(),
        countries: (x.countries ?? []).map((c: any) => String(c.iso_2)),
      }))
    },
    async storeExists(store_id) {
      const rows = await r(Modules.SALES_CHANNEL).listSalesChannels(
        { id: store_id },
        { take: 1, select: ["id"] }
      )
      return rows.length === 1
    },
    async orders(filter) {
      const query = r(ContainerRegistrationKeys.QUERY)
      const out: RawOrder[] = []
      let lines = 0
      for (let skip = 0; ; skip += PAGE) {
        const { data } = await query.graph({
          entity: "order",
          fields: ORDER_FIELDS,
          filters: {
            sales_channel_id: filter.store_id,
            region_id: filter.region_ids,
            created_at: {
              $gte: filter.created_from.toISOString(),
              $lt: filter.created_to.toISOString(),
            },
          },
          pagination: { skip, take: PAGE, order: { id: "ASC" } },
        })
        for (const o of data as RawOrder[]) lines += o.items?.length ?? 0
        // Stop reading at once: no partial result is ever returned.
        if (lines > MAX_ORDER_LINES) throw periodTooLarge()
        out.push(...data)
        if (data.length < PAGE) return out
      }
    },
    offers: (variant_ids) =>
      chunked(variant_ids, (ids) =>
        r(SUPPLIER_OFFER_MODULE).listSupplierOffers(
          { variant_id: ids },
          {
            ...ALL,
            select: ["id", "supplier_id", "external_variant_id", "variant_id"],
          }
        )
      ),
    variantLinks: (variant_ids) =>
      chunked(variant_ids, (ids) =>
        r(SUPPLIER_CATALOGUE_MODULE).listSupplierVariantLinks(
          { variant_id: ids },
          {
            ...ALL,
            select: [
              "supplier_id",
              "external_variant_id",
              "link_id",
              "variant_id",
            ],
          }
        )
      ),
    costHistory: (offer_ids) =>
      chunked(offer_ids, (ids) =>
        r(SUPPLIER_OFFER_MODULE).listSupplierCostHistories(
          { offer_id: ids },
          {
            ...ALL,
            select: [
              "id",
              "offer_id",
              "new_currency",
              "new_amount_minor",
              "cost_includes_vat",
              "created_at",
            ],
          }
        )
      ),
    async costInputs(link_ids) {
      const validation = r(PRODUCT_VALIDATION_MODULE)
      const select = {
        ...ALL,
        select: ["id", "link_id", "market", "kind", "value", "entered_at"],
      }
      const [fees, shipping] = await Promise.all([
        validation.listValidationCostInputs(
          {
            kind: ["payment_fee_bp", "payment_fee_fixed_minor"],
            link_id: null,
          },
          select
        ),
        chunked(link_ids, (ids) =>
          validation.listValidationCostInputs(
            { kind: "shipping_cost_minor", link_id: ids },
            select
          )
        ),
      ])
      return [...fees, ...shipping]
    },
    entriesAsOf: (kind, store_id, at) =>
      analytics().entriesAsOf({ kind, store_id, at }),
    refundsCheckedUntil: (store_id) =>
      analytics().refundsCheckedUntil(store_id),
    refundsForLines: (ids) => analytics().refundsForLines(ids),
    async chargebackEntries(store_id, order_ids) {
      if (order_ids.length === 0) return []
      return r(FINANCE_LEDGER_MODULE).chargebackEntriesForOrders({
        store_id,
        order_ids,
      })
    },
  }
}
