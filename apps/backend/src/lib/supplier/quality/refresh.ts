import type { SupplierConfig, SupplierId } from "../contract"
import type { LinkView, SupplierPipelinePorts } from "../orchestrator/ports"
import type { QualityScoreRow, SyncStore } from "../orchestrator/store"
import { supplierMetrics } from "../orchestrator/metrics"
import { scoreProduct, type QualityInput } from "./rules"

/**
 * Recomputes and stores the quality score of every link of one supplier
 * (after each writing run, and on demand). Read-only towards the catalogue.
 */

export const DEFAULT_STOCK_MAX_AGE_MINUTES = 1440
export const DEFAULT_COST_MAX_AGE_MINUTES = 10080
const PAGE = 200

type Deps = { ports: SupplierPipelinePorts; store: SyncStore; now(): Date }

export async function qualityInputs(
  deps: Deps,
  supplier: SupplierConfig,
  links: LinkView[],
  successRate: number | null
): Promise<QualityInput[]> {
  const variantIds = links.flatMap((l) =>
    l.variants.map((v) => v.external_variant_id)
  )
  const offers = variantIds.length
    ? await deps.ports.offers.listOffers(supplier.id, variantIds)
    : []
  const productIds = links.map((l) => l.product_id).filter(Boolean) as string[]
  const content = await deps.ports.content.contentOf(productIds)
  const now = deps.now()
  return links.map((l) => {
    const ids = new Set(l.variants.map((v) => v.external_variant_id))
    const c = l.product_id ? content.get(l.product_id) : undefined
    return {
      variants: l.variants,
      quarantine: l.quarantine ?? null,
      offers: offers
        .filter((o) => ids.has(o.external_variant_id))
        .map((o) => ({
          external_variant_id: o.external_variant_id,
          stock_state: o.stock_state,
          stock_observed_at: o.stock_observed_at,
          stock_stale: o.stock_stale,
          cost_status: o.cost_status,
          cost_currency: o.cost?.currency ?? null,
          cost_observed_at: o.cost_observed_at,
        })),
      content: c ? { de: c.de, nl: c.nl, images: c.images } : null,
      attributes: Array.isArray(l.attributes) ? l.attributes.length : null,
      supplier_currencies: supplier.currencies,
      supplier_success_rate: successRate,
      stock_max_age_minutes:
        supplier.mapping.stock_max_age_minutes ?? DEFAULT_STOCK_MAX_AGE_MINUTES,
      cost_max_age_minutes:
        supplier.mapping.cost_max_age_minutes ?? DEFAULT_COST_MAX_AGE_MINUTES,
      now,
    }
  })
}

export async function refreshQuality(
  deps: Deps,
  supplierId: SupplierId
): Promise<number> {
  const supplier = await deps.ports.registry.getSupplier(supplierId)
  if (!supplier) return 0
  const metrics = await supplierMetrics(deps, supplier)
  let skip = 0
  let stored = 0
  for (;;) {
    const links = await deps.ports.links.listLinks(supplierId, {
      skip,
      take: PAGE,
    })
    if (!links.length) break
    const inputs = await qualityInputs(
      deps,
      supplier,
      links,
      metrics.success_rate
    )
    const computed_at = deps.now().toISOString()
    const rows: QualityScoreRow[] = links.map((l, i) => {
      const s = scoreProduct(inputs[i])
      return {
        link_id: l.id,
        supplier_id: supplierId,
        product_id: l.product_id,
        score: s.score,
        rules_version: s.rules_version,
        components: s.components,
        computed_at,
      }
    })
    await deps.store.upsertQualityScores(rows)
    stored += rows.length
    if (links.length < PAGE) break
    skip += PAGE
  }
  return stored
}
