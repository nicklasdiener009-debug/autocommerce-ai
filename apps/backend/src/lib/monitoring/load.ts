import type { StoreProfile } from "../launch/types"
import type { Market } from "../validation/types"
import { monitor } from "./rules"
import type {
  Finding,
  Freshness,
  LinkInput,
  ProductStoreInput,
  Severity,
} from "./types"

/** Reads the monitoring loader needs. Every port only reads. */
export type MonitoringPorts = {
  now(): Date
  listStores(): Promise<StoreProfile[]>
  /** Setup problems of the store (empty: ok); null when they cannot be read. */
  storeProblems(store: StoreProfile): Promise<string[] | null>
  /** Products linked to the sales channel, with their status and variants. */
  channelProducts(
    sales_channel_id: string
  ): Promise<{ id: string; status: string; variant_ids: string[] }[]>
  /**
   * Rows of the store's own price list: the variant they price and their
   * region rule (null: every market of the store).
   */
  storePriceRows(
    store: StoreProfile
  ): Promise<{ variant_id: string; region_id: string | null }[]>
  /** Country codes (lower case) each region serves. */
  regionCountries(): Promise<Map<string, string[]>>
  /** Supplier links whose `product_id` is one of these products. */
  linksOf(product_ids: string[]): Promise<{ id: string; product_id: string }[]>
  eligibility(
    link_id: string,
    store_id: string
  ): Promise<{ eligible: boolean | null; reasons: string[] }>
  freshness(link_id: string): Promise<{ stock: Freshness; cost: Freshness }>
}

export type MonitoringFilter = { store_id?: string; severity?: Severity }

/**
 * The markets a store price row prices: a row without a region prices every
 * market of the store, a row with a region only the markets that region
 * serves.
 */
export function rowMarkets(
  row: { region_id: string | null },
  storeMarkets: Market[],
  regions: Map<string, string[]>
): Market[] {
  if (row.region_id === null) return storeMarkets
  const countries = regions.get(row.region_id) ?? []
  return storeMarkets.filter((m) => countries.includes(m))
}

/** Reads live stores and products and builds the rules' inputs. */
export async function loadInputs(
  ports: MonitoringPorts,
  filter: MonitoringFilter = {}
): Promise<ProductStoreInput[]> {
  const stores = (await ports.listStores()).filter(
    (s) => !filter.store_id || s.id === filter.store_id
  )
  const regions = await ports.regionCountries()
  const inputs: ProductStoreInput[] = []
  const linksByProduct = new Map<string, { id: string }[]>()
  const freshness = new Map<string, { stock: Freshness; cost: Freshness }>()

  for (const store of stores) {
    // Only products live in this store are looked at further.
    const live = (await ports.channelProducts(store.sales_channel_id)).filter(
      (p) => p.status === "published"
    )
    if (!live.length) continue
    const markets: Market[] = [store.market]
    const setup_problems = await ports.storeProblems(store)
    const prices = (await ports.storePriceRows(store)).flatMap((r) =>
      rowMarkets(r, markets, regions).map((market) => ({
        variant_id: r.variant_id,
        market,
      }))
    )
    const unseen = live.map((p) => p.id).filter((id) => !linksByProduct.has(id))
    if (unseen.length) {
      for (const id of unseen) linksByProduct.set(id, [])
      for (const l of await ports.linksOf(unseen))
        linksByProduct.get(l.product_id)?.push({ id: l.id })
    }

    for (const p of live) {
      const links: LinkInput[] = []
      for (const l of linksByProduct.get(p.id) ?? []) {
        if (!freshness.has(l.id))
          freshness.set(l.id, await ports.freshness(l.id))
        const e = await ports.eligibility(l.id, store.id)
        links.push({
          link_id: l.id,
          eligible: e.eligible,
          reasons: e.reasons,
          ...freshness.get(l.id)!,
        })
      }
      inputs.push({
        product_id: p.id,
        store_id: store.id,
        published: true,
        linked: true,
        variant_ids: p.variant_ids,
        markets,
        prices,
        links,
        setup_problems,
      })
    }
  }
  return inputs
}

export type MonitoringReport = {
  rules_version: string
  generated_at: string
  findings: Finding[]
}

export async function monitoringReport(
  ports: MonitoringPorts,
  filter: MonitoringFilter = {}
): Promise<Omit<MonitoringReport, "rules_version">> {
  const generated_at = ports.now().toISOString()
  const findings = monitor(await loadInputs(ports, filter)).filter(
    (f) => !filter.severity || f.severity === filter.severity
  )
  return { generated_at, findings }
}
