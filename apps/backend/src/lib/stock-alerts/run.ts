import type { ExceptionPort, OpenExceptionInput } from "../ops/exception-port"
import {
  evaluateVariantStock,
  stockAlertDedupeKey,
  type OfferStock,
  type StockAlertConfig,
} from "./rules"

/** Reads of the stock alert run. Every port only reads. */
export type StockAlertPorts = {
  now(): Date
  listStores(): Promise<{ id: string; sales_channel_id: string }[]>
  channelProducts(
    sales_channel_id: string
  ): Promise<{ id: string; status: string; variant_ids: string[] }[]>
  /** Supplier offers of Medusa variants, grouped by variant id. */
  offersOf(variant_ids: string[]): Promise<Map<string, OfferStock[]>>
}

export type StockAlertResult = {
  stores: number
  variants: number
  findings: number
  exceptions: number
  deduped: number
  failed: number
}

/**
 * Opens one deduplicated `inventory_shortage` exception per published,
 * supplier-backed variant whose stock is low or stale. Alert only: nothing is
 * unpublished or changed. A failed exception open is counted out, not thrown.
 */
export async function runStockAlerts(
  ports: StockAlertPorts,
  exceptions: ExceptionPort,
  config: StockAlertConfig
): Promise<StockAlertResult> {
  const now = ports.now()
  const out: StockAlertResult = {
    stores: 0,
    variants: 0,
    findings: 0,
    exceptions: 0,
    deduped: 0,
    failed: 0,
  }
  for (const store of await ports.listStores()) {
    out.stores++
    const live = (await ports.channelProducts(store.sales_channel_id)).filter(
      (p) => p.status === "published"
    )
    const variantIds = [...new Set(live.flatMap((p) => p.variant_ids))]
    if (!variantIds.length) continue
    const offers = await ports.offersOf(variantIds)
    for (const variant_id of variantIds) {
      out.variants++
      for (const f of evaluateVariantStock(
        offers.get(variant_id) ?? [],
        config,
        now
      )) {
        out.findings++
        const input: OpenExceptionInput = {
          kind: "inventory_shortage",
          severity: f.severity,
          store_id: store.id,
          subject_type: "variant_stock",
          subject_id: variant_id,
          dedupe_key: stockAlertDedupeKey(store.id, variant_id, f.kind),
          reason_code: f.kind,
          evidence: { variant_id, ...f.details },
          responsible_role: "catalogue_admin",
          recommended_action:
            f.kind === "stock_low"
              ? "restock_or_unpublish"
              : "rerun_stock_sync",
          retry_eligible: false,
          approval_required: false,
        }
        try {
          const r = await exceptions.open(input)
          if (r.created) out.exceptions++
          else out.deduped++
        } catch {
          out.failed++ // the next run retries
        }
      }
    }
  }
  return out
}
