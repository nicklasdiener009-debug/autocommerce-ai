import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { SUPPLIER_CATALOGUE_MODULE } from "../../modules/supplier-catalogue"
import type SupplierCatalogueModuleService from "../../modules/supplier-catalogue/service"
import {
  STORE_LAUNCH_MODULE,
  storeSetup,
  type StoreLaunchModuleService,
} from "../../modules/store-launch"
import { REGION_RULE } from "../../modules/store-launch/rules"
import { buildInputs } from "../validation/run/inputs"
import { containerValidationDeps } from "../validation/run/medusa"
import { ValidationError, readEligibility } from "../validation/run/run"
import type { MonitoringPorts } from "./load"
import { freshnessOf } from "./rules"
import { readAllPages } from "./paginate"

/**
 * Medusa reads for the monitoring loader. Nothing here writes: stores come
 * from `store_launch`, products and prices from Medusa's query and pricing
 * module, eligibility from `readEligibility` (which never writes) and
 * freshness from the same supplier rows validation reads.
 */
export function containerMonitoringPorts(
  container: MedusaContainer
): MonitoringPorts {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const deps = containerValidationDeps(container)
  return {
    now: () => new Date(),

    listStores: () =>
      container
        .resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
        .listStores(),

    async storeProblems(store) {
      try {
        return await storeSetup(container).inspectStore(store.id)
      } catch {
        return null
      }
    },

    async channelProducts(sales_channel_id) {
      // The product-to-channel link table, then the products themselves.
      const links = await readAllPages(async (skip, take) => {
        const { data } = await query.graph({
          entity: "product_sales_channel",
          fields: ["product_id"],
          filters: { sales_channel_id },
          pagination: { skip, take, order: { product_id: "ASC" } },
        } as any)
        return data as any[]
      })
      const ids = [...new Set(links.map((l) => l?.product_id).filter(Boolean))]
      if (!ids.length) return []
      const data = await readAllPages(async (skip, take) => {
        const r = await query.graph({
          entity: "product",
          fields: ["id", "status", "variants.id"],
          filters: { id: ids },
          pagination: { skip, take, order: { id: "ASC" } },
        } as any)
        return r.data as any[]
      })
      return data
        .filter((p) => p?.id)
        .map((p) => ({
          id: p.id,
          status: String(p.status),
          variant_ids: ((p.variants ?? []) as any[])
            .map((v) => v?.id)
            .filter(Boolean),
        }))
    },

    async storePriceRows(store) {
      const pricing = container.resolve(Modules.PRICING)
      const rows = (await pricing.listPrices(
        { price_list_id: [store.price_list_id] } as any,
        { relations: ["price_rules"], take: null } as any
      )) as any[]
      const eur = rows.filter(
        (p) => String(p.currency_code).toLowerCase() === "eur"
      )
      const setIds = [
        ...new Set(eur.map((p) => p.price_set_id ?? p.price_set?.id)),
      ].filter(Boolean)
      if (!setIds.length) return []
      const { data: variants } = await query.graph({
        entity: "variant",
        fields: ["id", "price_set.id"],
        filters: { price_set: { id: setIds } } as any,
      })
      const variantOf = new Map<string, string>()
      for (const v of variants as any[])
        if (v?.price_set?.id) variantOf.set(v.price_set.id, v.id)
      return eur.flatMap((p) => {
        const variant_id = variantOf.get(p.price_set_id ?? p.price_set?.id)
        if (!variant_id) return []
        const region = (p.price_rules ?? []).find(
          (r: any) => r.attribute === REGION_RULE
        )
        return [{ variant_id, region_id: region ? String(region.value) : null }]
      })
    },

    async regionCountries() {
      const regions = await container
        .resolve(Modules.REGION)
        .listRegions({}, { relations: ["countries"], take: null } as any)
      return new Map(
        regions.map((r: any) => [
          r.id,
          ((r.countries ?? []) as any[]).map((c) =>
            String(c.iso_2).toLowerCase()
          ),
        ])
      )
    },

    async linksOf(product_ids) {
      const rows = (await container
        .resolve<SupplierCatalogueModuleService>(SUPPLIER_CATALOGUE_MODULE)
        .listSupplierProductLinks(
          { product_id: product_ids },
          { select: ["id", "product_id"], take: null }
        )) as { id: string; product_id: string }[]
      return rows.map((r) => ({ id: r.id, product_id: r.product_id }))
    },

    async eligibility(link_id, store_id) {
      try {
        const e = await readEligibility(deps, link_id, store_id)
        return { eligible: e.eligible, reasons: [...e.reasons] }
      } catch (e) {
        if (e instanceof ValidationError)
          return { eligible: null, reasons: [e.code] }
        throw e
      }
    },

    async freshness(link_id) {
      const raw = await deps.source.load(link_id, null)
      if (!raw) return { stock: "unknown", cost: "unknown" }
      return freshnessOf(buildInputs(raw, []))
    },
  }
}
