import type { SupplierId } from "../contract"
import type { SupplierPipelinePorts } from "../orchestrator/ports"
import type { SyncStore } from "../orchestrator/store"
import {
  supplierMetrics,
  type ReliabilityMetrics,
} from "../orchestrator/metrics"

/**
 * Research export (supplier-pipeline.md section 12, "AI preparation"):
 * structured, read-only facts per linked product for later product research.
 * JSON only, catalogue and supplier data only (no customer data, no secrets),
 * and nothing here calls an AI model.
 */

export const RESEARCH_EXPORT_FORMAT = "autocommerce.supplier-research.v1"
export const EXPORT_MAX_LINKS = 5000
const PAGE = 200

type Deps = { ports: SupplierPipelinePorts; store: SyncStore; now(): Date }

export async function researchExport(
  deps: Deps,
  opts: { supplier_id?: SupplierId; limit?: number } = {}
) {
  const limit = Math.min(opts.limit ?? EXPORT_MAX_LINKS, EXPORT_MAX_LINKS)
  const suppliers = opts.supplier_id
    ? [await deps.ports.registry.getSupplier(opts.supplier_id)].filter(Boolean)
    : await deps.ports.registry.listSuppliers()
  const items: unknown[] = []
  const reliability: Record<string, ReliabilityMetrics> = {}
  for (const s of suppliers as NonNullable<(typeof suppliers)[number]>[]) {
    reliability[s.id] = await supplierMetrics(deps, s)
    for (let skip = 0; items.length < limit; skip += PAGE) {
      const links = await deps.ports.links.listLinks(s.id, { skip, take: PAGE })
      if (!links.length) break
      const vids = links.flatMap((l) =>
        l.variants.map((v) => v.external_variant_id)
      )
      const [offers, history, scores] = await Promise.all([
        deps.ports.offers.listOffers(s.id, vids),
        deps.ports.offers.costHistorySummary(s.id, vids),
        deps.store.listQualityScores({
          link_ids: links.map((l) => l.id),
          take: PAGE,
        }),
      ])
      const scoreOf = new Map(scores.map((q) => [q.link_id, q]))
      const offerOf = new Map(offers.map((o) => [o.external_variant_id, o]))
      for (const l of links) {
        if (items.length >= limit) break
        const q = scoreOf.get(l.id)
        items.push({
          link_id: l.id,
          supplier_id: s.id,
          product_id: l.product_id,
          external_product_id: l.external_product_id,
          brand: l.brand ?? null,
          category_ref: l.category_ref ?? null,
          attributes: l.attributes ?? [],
          variants: l.variants.map((v) => {
            const o = offerOf.get(v.external_variant_id)
            return {
              external_variant_id: v.external_variant_id,
              sku: v.sku ?? null,
              gtin: v.gtin ?? null,
              mpn: v.mpn ?? null,
              cost: o?.cost ?? null,
              cost_includes_vat: o?.cost_includes_vat ?? null,
              cost_status: o?.cost_status ?? null,
              cost_observed_at: o?.cost_observed_at ?? null,
              cost_history: history[v.external_variant_id] ?? null,
              rrp: o?.rrp ?? null,
              stock_state: o?.stock_state ?? null,
              quantity: o?.quantity ?? null,
              stock_observed_at: o?.stock_observed_at ?? null,
              stock_stale: o?.stock_stale ?? null,
            }
          }),
          quality: q
            ? {
                score: q.score,
                rules_version: q.rules_version,
                components: q.components,
                computed_at: q.computed_at,
              }
            : null,
          provenance: l.provenance,
          last_seen_at: l.last_seen_at ?? null,
        })
      }
      if (links.length < PAGE) break
    }
  }
  return {
    format: RESEARCH_EXPORT_FORMAT,
    generated_at: deps.now().toISOString(),
    suppliers: Object.keys(reliability),
    reliability,
    items,
    truncated: items.length >= limit,
  }
}
