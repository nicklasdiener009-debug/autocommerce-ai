import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { PRODUCT_RESEARCH_MODULE } from "../../modules/product-research"
import { SUPPLIER_MODULE } from "../../modules/supplier"
import { SUPPLIER_CATALOGUE_MODULE } from "../../modules/supplier-catalogue"
import { SUPPLIER_OFFER_MODULE } from "../../modules/supplier-offer"
import { SUPPLIER_SYNC_MODULE } from "../../modules/supplier-sync"
import {
  eurPriceBasis,
  type RawLink,
  type RawQuality,
  type RawRef,
} from "./inputs"
import {
  LIFECYCLE_MODULE,
  type LifecycleModuleService,
} from "../../modules/lifecycle"
import {
  type AssumptionRow,
  type CandidateFacts,
  type CandidateRow,
  type LifecyclePort,
  type MatchRow,
  type ReportRowStored,
  type ResearchDeps,
  type ResearchSource,
  type ResearchStore,
  type ScoreRow,
} from "./ports"
import { rulesFromEnv, type ResearchRules } from "./rules"

/**
 * Wiring of the research ports to the real modules. Reads PROMPT-004 module
 * services and Medusa prices only (no writes there); writes only the
 * `product_research` module; lifecycle events go through the shared
 * `lifecycle` module service (AG-005-01, section 5.1), which enforces the
 * gates.
 */

const iso = (d: unknown) => new Date(d as string).toISOString()

const candidateOf = (r: any): CandidateRow => ({
  id: r.id,
  link_id: r.link_id,
  product_id: r.product_id,
  supplier_id: r.supplier_id,
  status: r.status,
  duplicate_of: r.duplicate_of ?? null,
  created_from_run_id: r.created_from_run_id ?? null,
  actor_type: r.actor_type ?? null,
  actor_id: r.actor_id ?? null,
  created_at: iso(r.created_at),
})

const scoreOf = (r: any): ScoreRow => ({
  id: r.id,
  candidate_id: r.candidate_id,
  scoring_version: r.scoring_version,
  inputs: r.inputs,
  weights: r.weights,
  components: r.components,
  total: Number(r.total),
  confidence: r.confidence,
  missing: r.missing,
  disqualifiers: r.disqualifiers,
  reasons: r.reasons,
  computed_at: iso(r.computed_at),
  actor_type: r.actor_type ?? null,
  actor_id: r.actor_id ?? null,
})

const assumptionOf = (r: any): AssumptionRow => ({
  id: r.id,
  candidate_id: r.candidate_id,
  key: r.key,
  value: r.value,
  unit: r.unit ?? null,
  entered_by: r.entered_by,
  entered_at: iso(r.entered_at),
  note: r.note ?? null,
})

const reportOf = (r: any): ReportRowStored => ({
  id: r.id,
  scoring_version: r.scoring_version,
  generated_at: iso(r.generated_at),
  candidate_ids: r.candidate_ids,
  body_json: r.body_json,
  actor_type: r.actor_type ?? null,
  actor_id: r.actor_id ?? null,
})

function isUniqueViolation(e: unknown): boolean {
  const x = e as { code?: unknown; type?: string; message?: string }
  return (
    x?.code === "23505" ||
    x?.type === "duplicate_error" ||
    /already exists|duplicate key|unique/i.test(String(x?.message ?? ""))
  )
}

export function moduleStore(svc: any): ResearchStore {
  return {
    async listCandidates(f, page) {
      const where: Record<string, unknown> = {}
      if (f.ids) where.id = f.ids
      if (f.link_ids) where.link_id = f.link_ids
      if (f.status) where.status = f.status
      const rows = await svc.listResearchCandidates(where, {
        skip: page.skip,
        take: page.take,
        order: { created_at: "ASC", id: "ASC" },
      })
      return rows.map(candidateOf)
    },
    async createCandidate(row) {
      return candidateOf(await svc.createResearchCandidates(row))
    },
    async deleteCandidate(id) {
      await svc.deleteResearchCandidates(id)
    },
    async updateCandidate(id, patch) {
      await svc.updateResearchCandidates({ id, ...patch })
    },
    async addScore(row) {
      return scoreOf(
        await svc.createResearchScores({
          actor_type: null,
          actor_id: null,
          ...row,
          computed_at: new Date(row.computed_at),
        })
      )
    },
    async latestScores(ids) {
      const out = new Map<string, ScoreRow>()
      if (!ids.length) return out
      const rows = await svc.listResearchScores(
        { candidate_id: ids },
        { order: { computed_at: "DESC", id: "DESC" }, take: null }
      )
      for (const r of rows)
        if (!out.has(r.candidate_id)) out.set(r.candidate_id, scoreOf(r))
      return out
    },
    async listScores(candidateId, take) {
      const rows = await svc.listResearchScores(
        { candidate_id: candidateId },
        { order: { computed_at: "DESC", id: "DESC" }, take }
      )
      return rows.map(scoreOf)
    },
    async addAssumption(row) {
      return assumptionOf(
        await svc.createResearchAssumptions({
          ...row,
          entered_at: new Date(row.entered_at),
        })
      )
    },
    async listAssumptions(ids) {
      if (!ids.length) return []
      const rows = await svc.listResearchAssumptions(
        { candidate_id: ids },
        { order: { entered_at: "ASC" }, take: null }
      )
      return rows.map(assumptionOf)
    },
    async createReport(row) {
      return reportOf(
        await svc.createResearchReports({
          ...row,
          generated_at: new Date(row.generated_at),
        })
      )
    },
    async getReport(id) {
      const [r] = await svc.listResearchReports({ id }, { take: 1 })
      return r ? reportOf(r) : null
    },
    async listReports(page) {
      const rows = await svc.listResearchReports(
        {},
        {
          skip: page.skip,
          take: page.take,
          order: { generated_at: "DESC" },
          select: ["id", "scoring_version", "generated_at", "candidate_ids"],
        }
      )
      return rows.map((r: any) => ({
        ...reportOf(r),
        body_json: undefined as any,
      }))
    },
    async acquireRunLock(key, ttlMs) {
      const holder = `run_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const row = await svc.createResearchRunLocks({
            lock_key: key,
            holder,
            expires_at: new Date(Date.now() + ttlMs),
          })
          return row.id as string
        } catch (e) {
          if (!isUniqueViolation(e)) throw e
          // Free a lock whose run died (past its expiry), then try once more.
          const [cur] = await svc.listResearchRunLocks(
            { lock_key: key },
            { take: 1 }
          )
          if (!cur || new Date(cur.expires_at).getTime() > Date.now())
            return null
          await svc.deleteResearchRunLocks(cur.id)
        }
      }
      return null
    },
    async releaseRunLock(token) {
      await svc.deleteResearchRunLocks(token)
    },
  }
}

const FINISHED = ["succeeded", "partial", "failed"]

const timeOf = (r: RawRef) => {
  const t = r.at == null ? NaN : new Date(r.at).getTime()
  return Number.isFinite(t) ? t : -Infinity
}
/** Newest first; equal times fall back to the larger id for a stable pick. */
const newer = (a: RawRef, b: RawRef) =>
  timeOf(a) > timeOf(b) || (timeOf(a) === timeOf(b) && a.id > b.id)

export function containerSource(container: MedusaContainer): ResearchSource {
  const r = (k: string) => container.resolve(k) as any
  const catalogue = () => r(SUPPLIER_CATALOGUE_MODULE)
  const sync = () => r(SUPPLIER_SYNC_MODULE)
  const offers = () => r(SUPPLIER_OFFER_MODULE)
  const registry = () => r(SUPPLIER_MODULE)
  return {
    async listLinksWithProduct(page) {
      return catalogue().listSupplierProductLinks(
        { product_id: { $ne: null } },
        { skip: page.skip, take: page.take, order: { id: "ASC" } }
      ) as Promise<RawLink[]>
    },
    async qualityRows(linkIds) {
      const out = new Map<string, RawQuality>()
      if (!linkIds.length) return out
      const rows = await sync().listProductQualityScores(
        { link_id: linkIds },
        { take: null }
      )
      for (const q of rows) out.set(q.link_id, q)
      return out
    },
    async matches(linkIds) {
      if (!linkIds.length) return []
      const rows = await catalogue().listSupplierMatchCandidates(
        {
          $or: [{ link_a_id: linkIds }, { link_b_id: linkIds }],
          status: ["proposed", "confirmed_same", "different"],
        },
        { take: null }
      )
      return rows.map((m: MatchRow) => ({
        link_a_id: m.link_a_id,
        link_b_id: m.link_b_id,
        status: m.status,
      }))
    },
    async loadFacts(candidates, rules: ResearchRules) {
      const out = new Map<string, CandidateFacts>()
      if (!candidates.length) return out
      const links: any[] = await catalogue().listSupplierProductLinks(
        { id: candidates.map((c) => c.link_id) },
        { take: null }
      )
      const linkOf = new Map(links.map((l) => [l.id, l]))
      const quality = await this.qualityRows(links.map((l) => l.id))

      // Medusa EUR price preference: the VAT basis of operator-set prices.
      const pricing = r(Modules.PRICING)
      const [pref] = await pricing.listPricePreferences(
        { attribute: "currency_code", value: "eur" },
        { take: 1 }
      )
      const currencyIncludesVat: boolean | null =
        pref && typeof pref.is_tax_inclusive === "boolean"
          ? pref.is_tax_inclusive
          : null
      // An EUR region's own preference overrides the currency one in Medusa;
      // a disagreeing one makes the basis unknown.
      const eurRegions: any[] = await r(Modules.REGION).listRegions(
        { currency_code: "eur" },
        { take: null, select: ["id"] }
      )
      const regionPrefs: any[] = eurRegions.length
        ? await pricing.listPricePreferences(
            { attribute: "region_id", value: eurRegions.map((x) => x.id) },
            { take: null }
          )
        : []
      const priceIncludesVat = eurPriceBasis(
        currencyIncludesVat,
        regionPrefs.map((p) => p.is_tax_inclusive)
      )

      const variantIds = links.flatMap((l) =>
        (Array.isArray(l.variants) ? l.variants : [])
          .map((v: any) => v.variant_id)
          .filter(Boolean)
      )
      const prices: CandidateFacts["prices"] = []
      if (variantIds.length) {
        const query = r(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({
          entity: "product_variant",
          fields: [
            "id",
            "price_set.prices.amount",
            "price_set.prices.currency_code",
            "price_set.prices.rules_count",
            "price_set.prices.price_list_id",
          ],
          filters: { id: variantIds },
        })
        for (const v of data as any[]) {
          for (const p of v.price_set?.prices ?? []) {
            // Base prices only: no rules and no price list.
            if ((p.rules_count ?? 0) === 0 && !p.price_list_id) {
              prices.push({
                variant_id: v.id,
                currency_code: p.currency_code,
                amount: p.amount,
              })
            }
          }
        }
      }

      const bySupplier = new Map<string, any[]>()
      for (const l of links)
        bySupplier.set(l.supplier_id, [
          ...(bySupplier.get(l.supplier_id) ?? []),
          l,
        ])
      const supplierFacts = new Map<
        string,
        {
          supplier: any
          runs: any[]
          offers: any[]
          history: Map<string, { n: number; latest: RawRef }>
          alerts: Map<string, RawRef[]>
        }
      >()
      const window = Math.max(
        rules.reliability_window_runs,
        rules.disqualify.failed_runs_in_a_row
      )
      for (const [sid, ls] of bySupplier) {
        let supplier: any
        try {
          supplier = await registry().getSupplier(sid)
        } catch {
          supplier = { status: "unknown", mapping: {} }
        }
        const runs = await sync().listSupplierSyncRuns(
          { supplier_id: sid, status: FINISHED },
          {
            order: { finished_at: "DESC" },
            take: window,
            select: ["id", "status", "finished_at", "started_at"],
          }
        )
        const ext = ls.flatMap((l) =>
          (Array.isArray(l.variants) ? l.variants : []).map(
            (v: any) => v.external_variant_id
          )
        )
        const offerRows = ext.length
          ? await offers().listSupplierOffers(
              { supplier_id: sid, external_variant_id: ext },
              { take: null }
            )
          : []
        const offerIds = offerRows.map((o: any) => o.id)
        const history = new Map<string, { n: number; latest: RawRef }>()
        const alerts = new Map<string, RawRef[]>()
        if (offerIds.length) {
          const [h, a] = await Promise.all([
            offers().listSupplierCostHistories(
              { offer_id: offerIds },
              { take: null, select: ["id", "offer_id", "created_at"] }
            ),
            offers().listSupplierPriceAlerts(
              { offer_id: offerIds, status: "open" },
              { take: null, select: ["id", "offer_id", "created_at"] }
            ),
          ])
          for (const x of h) {
            const cur = history.get(x.offer_id)
            const r: RawRef = { id: x.id, at: x.created_at ?? null }
            history.set(x.offer_id, {
              n: (cur?.n ?? 0) + 1,
              latest: cur && !newer(r, cur.latest) ? cur.latest : r,
            })
          }
          for (const x of a)
            alerts.set(x.offer_id, [
              ...(alerts.get(x.offer_id) ?? []),
              { id: x.id, at: x.created_at ?? null },
            ])
        }
        supplierFacts.set(sid, {
          supplier,
          runs,
          offers: offerRows,
          history,
          alerts,
        })
      }

      for (const c of candidates) {
        const l = linkOf.get(c.link_id)
        if (!l) continue
        const sf = supplierFacts.get(l.supplier_id)!
        const variants = Array.isArray(l.variants) ? l.variants : []
        const ext = new Set(variants.map((v: any) => v.external_variant_id))
        const variantOf = new Map(
          variants.map((v: any) => [
            v.external_variant_id,
            v.variant_id ?? null,
          ])
        )
        const mine = sf.offers
          .filter((o: any) => ext.has(o.external_variant_id))
          .map((o: any) => ({
            ...o,
            variant_id:
              o.variant_id ?? variantOf.get(o.external_variant_id) ?? null,
          }))
        const mineVariantIds = new Set(
          variants.map((v: any) => v.variant_id).filter(Boolean)
        )
        out.set(c.id, {
          link: l,
          quality: quality.get(l.id) ?? null,
          supplier: {
            status: sf.supplier.status,
            mapping: sf.supplier.mapping ?? {},
          },
          runs: sf.runs,
          offers: mine,
          cost_history_rows: mine.reduce(
            (n: number, o: any) => n + (sf.history.get(o.id)?.n ?? 0),
            0
          ),
          cost_history_latest: mine.reduce((best: RawRef | null, o: any) => {
            const r = sf.history.get(o.id)?.latest
            return r && (!best || newer(r, best)) ? r : best
          }, null),
          open_cost_alerts: mine.reduce(
            (n: number, o: any) => n + (sf.alerts.get(o.id)?.length ?? 0),
            0
          ),
          open_cost_alert_refs: mine.flatMap(
            (o: any) => sf.alerts.get(o.id) ?? []
          ),
          prices: prices.filter((p) => mineVariantIds.has(p.variant_id)),
          price_includes_vat: priceIncludesVat,
        })
      }
      return out
    },
  }
}

/** The shared lifecycle module service as the research lifecycle port. */
export function containerLifecycle(container: MedusaContainer): LifecyclePort {
  const svc = container.resolve<LifecycleModuleService>(LIFECYCLE_MODULE)
  return {
    currentState: (linkId) => svc.currentState(linkId),
    // States are plain numbers in research; the module validates them
    // (isLifecycleState) and the gates before writing.
    recordTransition: (input) =>
      svc.recordTransition(
        input as Parameters<LifecycleModuleService["recordTransition"]>[0]
      ),
  }
}

export function containerResearchDeps(
  container: MedusaContainer
): ResearchDeps {
  return {
    store: moduleStore(container.resolve(PRODUCT_RESEARCH_MODULE)),
    source: containerSource(container),
    lifecycle: containerLifecycle(container),
    rules: rulesFromEnv(),
    now: () => new Date(),
  }
}
