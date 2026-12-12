import type { MedusaContainer } from "@medusajs/framework/types"
import { SUPPLIER_OFFER_MODULE } from "../../modules/supplier-offer"
import { containerMonitoringPorts } from "../monitoring/medusa"
import type { OfferStock } from "./rules"
import type { StockAlertPorts } from "./run"

/** Stores and channel products come from the monitoring reads; offers from supplier_offer. */
export function containerStockAlertPorts(
  container: MedusaContainer
): StockAlertPorts {
  const monitoring = containerMonitoringPorts(container)
  return {
    now: () => new Date(),
    listStores: () => monitoring.listStores(),
    channelProducts: (id) => monitoring.channelProducts(id),
    async offersOf(variant_ids) {
      const svc = container.resolve(SUPPLIER_OFFER_MODULE) as any
      const rows = (await svc.listSupplierOffers(
        { variant_id: variant_ids },
        {
          select: [
            "variant_id",
            "stock_state",
            "stock_quantity",
            "stock_observed_at",
            "stock_stale",
          ],
          take: null,
        }
      )) as (OfferStock & { variant_id: string })[]
      const by = new Map<string, OfferStock[]>()
      for (const r of rows) {
        const list = by.get(r.variant_id) ?? []
        list.push(r)
        by.set(r.variant_id, list)
      }
      return by
    },
  }
}
