import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { containerResearchDeps } from "../lib/research/medusa"
import { generateCandidates, scoreCandidates } from "../lib/research/run"
import { LIFECYCLE_MODULE } from "../modules/lifecycle"
import { SUPPLIER_CATALOGUE_MODULE } from "../modules/supplier-catalogue"
import { SUPPLIER_OFFER_MODULE } from "../modules/supplier-offer"
import { SUPPLIER_SYNC_MODULE } from "../modules/supplier-sync"
import { SYNTHETIC_SUPPLIER_ID } from "./seed-demo-supplier"

/**
 * Supplier history for the product finder (test only, same flag as the
 * synthetic supplier). Synthetic data: finished sync runs, a stored quality
 * score per product link (one below the disqualify threshold), cost history
 * and the lifecycle step to "normalised", so research generates and scores
 * real candidates in the demo. Idempotent; nothing is published or priced.
 */

export const SEED_RESEARCH_ACTOR = {
  actor_type: "system" as const,
  actor_id: "seed-demo-research",
}
/** Stored quality scores by position of the link (0..100); one is below 40. */
export const SEED_QUALITY_SCORES = [92, 85, 78, 88, 71, 64, 33, 81]
const RULES = "seed-demo-1"
const RUN_COUNT = 4

/**
 * Component results whose rule-weighted value matches the stored score (the
 * scorer derives data quality from the component results, not the score):
 * 10 half-points are spread over 5 rules (pass 2, partial 1, fail 0).
 */
export const qualityComponents = (score: number) => {
  let left = Math.round(score / 10)
  return ["identity", "content", "images", "cost", "stock"].map((rule) => {
    const pts = Math.min(2, left)
    left -= pts
    return {
      rule,
      weight: 20,
      result: pts === 2 ? "pass" : pts === 1 ? "partial" : "fail",
    }
  })
}

export async function seedSyntheticResearchHistory(
  container: MedusaContainer,
  count: (k: string) => void
): Promise<{ generated: number; scored: number }> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
    info(m: string): void
  }
  const sync = container.resolve(SUPPLIER_SYNC_MODULE) as any
  const catalogue = container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
  const offers = container.resolve(SUPPLIER_OFFER_MODULE) as any
  const lifecycle = container.resolve(LIFECYCLE_MODULE) as any

  // 1. Finished runs (reliability window), only when none exist yet.
  const runs = await sync.listSupplierSyncRuns(
    { supplier_id: SYNTHETIC_SUPPLIER_ID },
    { take: 1 }
  )
  const runId = runs[0]?.id as string | undefined
  let lastRunId = runId ?? "seed-demo-synthetic"
  if (!runs.length) {
    const now = Date.now()
    for (let i = RUN_COUNT; i >= 1; i--) {
      const at = new Date(now - i * 3_600_000)
      const row = await sync.createSupplierSyncRuns({
        supplier_id: SYNTHETIC_SUPPLIER_ID,
        domain: "cost",
        kind: "price_only",
        effective_kind: "price_only",
        trigger: "scheduled",
        status: "succeeded",
        started_at: at,
        finished_at: new Date(at.getTime() + 60_000),
        counts: {},
        error_summary: {},
        source_meta: { seed: "demo-research" },
        quarantine: [],
      })
      lastRunId = row.id
      count("synthetic_sync_run")
    }
  }

  const links: any[] = await catalogue.listSupplierProductLinks(
    { supplier_id: SYNTHETIC_SUPPLIER_ID },
    { take: null, order: { id: "ASC" } }
  )
  let pos = 0
  for (const link of links) {
    const score = SEED_QUALITY_SCORES[pos++ % SEED_QUALITY_SCORES.length]
    // 2. Quality score (unique per link)
    const [q] = await sync.listProductQualityScores(
      { link_id: link.id },
      { take: 1 }
    )
    if (!q) {
      await sync.createProductQualityScores({
        link_id: link.id,
        supplier_id: SYNTHETIC_SUPPLIER_ID,
        product_id: link.product_id,
        score,
        rules_version: RULES,
        components: qualityComponents(score),
        computed_at: new Date(),
      })
      count("synthetic_quality_score")
    }
    // 3. Cost history: one row per offer (the first observed cost)
    for (const v of Array.isArray(link.variants) ? link.variants : []) {
      const [offer] = await offers.listSupplierOffers(
        {
          supplier_id: SYNTHETIC_SUPPLIER_ID,
          external_variant_id: v.external_variant_id,
        },
        { take: 1 }
      )
      if (!offer) continue
      const have = await offers.listSupplierCostHistories(
        { offer_id: offer.id },
        { take: 1 }
      )
      if (have.length) continue
      await offers.createSupplierCostHistories({
        supplier_id: SYNTHETIC_SUPPLIER_ID,
        offer_id: offer.id,
        external_variant_id: v.external_variant_id,
        old_currency: null,
        old_amount_minor: null,
        new_currency: "EUR",
        new_amount_minor: offer.cost_amount_minor,
        change_bp: null,
        cost_includes_vat: true,
        run_id: lastRunId,
        reason: "run",
      })
      count("synthetic_cost_history")
    }
    // 4. Lifecycle: supplier record (1), then normalised product (2)
    const state = await lifecycle.currentState(link.id)
    for (const [from, to] of [
      [null, 1],
      [1, 2],
    ] as const) {
      if ((state ?? 0) >= to) continue
      await lifecycle.recordTransition({
        link_id: link.id,
        product_id: link.product_id,
        from,
        to,
        actor: SEED_RESEARCH_ACTOR,
        evidence_ref: "seed-demo-research",
        rule_version: RULES,
      })
      count(`synthetic_lifecycle_${to}`)
    }
  }

  // 5. Generate and score through the real research service. Generation walks
  // every supplier's links, so it runs only when no other supplier has linked
  // products (a database with real suppliers is never touched), and scoring
  // is limited to the synthetic supplier's candidates.
  const others = await catalogue.listSupplierProductLinks(
    { supplier_id: { $ne: SYNTHETIC_SUPPLIER_ID }, product_id: { $ne: null } },
    { take: 1 }
  )
  if (others.length) {
    logger.info(
      "[seed-demo] research history: other suppliers have linked products, generate/score skipped"
    )
    return { generated: 0, scored: 0 }
  }
  const deps = containerResearchDeps(container)
  const gen = await generateCandidates(deps, SEED_RESEARCH_ACTOR)
  const mine = await deps.store.listCandidates(
    { link_ids: links.map((l) => l.id) },
    { skip: 0, take: links.length || 1 }
  )
  const scored = mine.length
    ? await scoreCandidates(deps, {
        candidate_ids: mine.map((c) => c.id),
        actor: SEED_RESEARCH_ACTOR,
      })
    : { scored: [] as unknown[] }
  logger.info(
    `[seed-demo] research history: ${gen.created.length} candidates created, ${scored.scored.length} scored (TEST ONLY)`
  )
  return { generated: gen.created.length, scored: scored.scored.length }
}
