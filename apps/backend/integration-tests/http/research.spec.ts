import { readFileSync } from "node:fs"
import { join } from "node:path"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { runImport } from "../../src/modules/catalogue-import/lib/run"
import { acmeTestSupplier } from "../../src/lib/supplier/connectors/examples/acme-test"
import { SUPPLIER_MODULE } from "../../src/modules/supplier"
import { SUPPLIER_CATALOGUE_MODULE } from "../../src/modules/supplier-catalogue"
import { SUPPLIER_OFFER_MODULE } from "../../src/modules/supplier-offer"
import { SUPPLIER_SYNC_MODULE } from "../../src/modules/supplier-sync"
import { PRODUCT_RESEARCH_MODULE } from "../../src/modules/product-research"
import { LIFECYCLE_MODULE } from "../../src/modules/lifecycle"
import researchGenerate, {
  GENERATE_CLI_ACTOR_ID,
} from "../../src/scripts/research-generate"
import researchScore, {
  SCORE_CLI_ACTOR_ID,
} from "../../src/scripts/research-score"

/**
 * Research admin API and the PROMPT-005 lifecycle test (product-lifecycle.md
 * sections 5.2 and 9): real Postgres, Redis, Medusa and PROMPT-004 modules,
 * supplier products imported under the reserved `sup-<id>` source, and the
 * real shared `lifecycle` module (AG-005-01) enforcing the gates; states 1-2
 * are written as its back-fill would write them. Synthetic data only.
 */

applyTestEnv()
process.env.RESEARCH_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/research"
const SUP = "res-sup"
const SOURCE = `sup-${SUP}`
const SAMPLES = join(__dirname, "../../src/scripts/catalogue-samples")

function supplierFeed() {
  const f = JSON.parse(
    readFileSync(join(SAMPLES, "demo-supplier.json"), "utf8")
  )
  f.source.id = SOURCE
  for (const p of f.products) {
    delete p.status
    p.external_id = `${SUP}-${p.external_id}`
    for (const v of p.variants) {
      v.external_id = `${SUP}-${v.external_id}`
      v.sku = `${SUP}-${v.sku}`.toUpperCase()
    }
  }
  return f
}

function supplierInput() {
  const {
    status,
    health,
    last_attempted_sync_at,
    last_successful_sync_at,
    ...input
  } = acmeTestSupplier("https://api.acme.example.test")
  ;(void status, health, last_attempted_sync_at, last_successful_sync_at)
  const ref = `SUPPLIER_${SUP.toUpperCase().replace(/-/g, "_")}__API_KEY`
  process.env[ref] = "zqw9"
  return {
    ...input,
    id: SUP,
    auth: {
      method: "api_key_header" as const,
      header: "X-Api-Key",
      secret_ref: ref,
    },
  }
}

const QUALITY = [
  { rule: "identifiers", weight: 12, result: "pass" },
  { rule: "variants", weight: 10, result: "pass" },
  { rule: "cost", weight: 12, result: "pass" },
  { rule: "stock", weight: 12, result: "pass" },
  { rule: "description", weight: 10, result: "partial" },
  { rule: "supplier_reliability", weight: 8, result: "fail" },
]

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let userId = ""
    const ok = { validateStatus: () => true }
    // The real lifecycle module (gates, append-only events).
    const lifecycle = {
      svc: () => container.resolve(LIFECYCLE_MODULE) as any,
      recordTransition(i: Record<string, unknown>) {
        return this.svc().recordTransition(i)
      },
      state(linkId: string): Promise<number | null> {
        return this.svc().currentState(linkId)
      },
      /** Every event of the test's links, oldest first. */
      async events(): Promise<any[]> {
        const all = (
          await Promise.all(linkIds.map((id) => this.svc().listEvents(id)))
        ).flat()
        return all.sort(
          (a: any, b: any) =>
            a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : 1)
        )
      },
    }
    /** product external id → {product_id, variants: [{ext, id}]} */
    const products: {
      product_id: string
      variants: { ext: string; id: string }[]
    }[] = []
    const linkIds: string[] = []

    const get = (p: string, h = admin) =>
      api.get(`${BASE}${p}`, { ...ok, ...h })
    const post = (p: string, b: unknown, h = admin) =>
      api.post(`${BASE}${p}`, b, { ...ok, ...h })

    async function catalogueSnapshot() {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: [
          "id",
          "status",
          "title",
          "variants.id",
          "variants.price_set.prices.amount",
          "variants.price_set.prices.currency_code",
          "sales_channels.id",
        ],
        filters: { external_id: { $like: `${SOURCE}:%` } },
      })
      return JSON.stringify(
        (data as any[])
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((p) => ({
            ...p,
            variants: [...p.variants]
              .sort((a: any, b: any) => a.id.localeCompare(b.id))
              .map((v: any) => ({
                ...v,
                price_set: {
                  prices: (v.price_set?.prices ?? [])
                    .map((x: any) => `${x.currency_code}:${x.amount}`)
                    .sort(),
                },
              })),
          }))
      )
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const feed = supplierFeed()
      const report = await runImport(container, {
        content: JSON.stringify(feed),
        format: "json",
        apply: true,
        profile: "supplier",
      })
      expect(report.status).toBe("completed")
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id", "sku", "product_id"],
        filters: {
          sku: feed.products.flatMap((p: any) =>
            p.variants.map((v: any) => v.sku)
          ),
        },
      })
      for (const p of feed.products) {
        const vs = p.variants.map((v: any) => ({
          ext: v.external_id,
          id: (data as any[]).find((d) => d.sku === v.sku).id,
        }))
        products.push({
          product_id: (data as any[]).find((d) => d.id === vs[0].id).product_id,
          variants: vs,
        })
      }

      await (container.resolve(SUPPLIER_MODULE) as any).createSupplier(
        supplierInput()
      )

      // PROMPT-004 rows as the supplier pipeline stores them.
      const catalogue = container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
      const now = new Date()
      const linkRows = await catalogue.createSupplierProductLinks([
        ...products.map((p, i) => ({
          // Fixed IDs: generation walks links by ID, so the first is the group root.
          id: `splink_res_${"ab"[i]}`,
          supplier_id: SUP,
          external_product_id: `${SUP}-P${i + 1}`,
          product_id: p.product_id,
          variants: p.variants.map((v) => ({
            external_variant_id: v.ext,
            variant_id: v.id,
          })),
          content_hash: `hash-${i + 1}`,
          provenance: {},
          data: {},
          last_run_id: "ssrun_res",
          last_result: "applied",
          last_seen_at: now,
        })),
        // A third link without a quality score: never a candidate.
        {
          id: "splink_res_c",
          supplier_id: SUP,
          external_product_id: `${SUP}-P3`,
          product_id: products[0].product_id,
          variants: [],
          provenance: {},
          data: {},
          last_run_id: "ssrun_res",
          last_result: "applied",
          last_seen_at: now,
        },
      ])
      linkIds.push(...linkRows.map((l: any) => l.id))
      await catalogue.createSupplierMatchCandidates({
        kind: "same_gtin",
        link_a_id: [linkIds[0], linkIds[1]].sort()[0],
        link_b_id: [linkIds[0], linkIds[1]].sort()[1],
        supplier_a_id: SUP,
        supplier_b_id: SUP,
        match_key: "04006381333931",
      })

      const offerSvc = container.resolve(SUPPLIER_OFFER_MODULE) as any
      for (const [i, p] of products.entries()) {
        for (const v of p.variants) {
          const offer = await offerSvc.createSupplierOffers({
            supplier_id: SUP,
            external_variant_id: v.ext,
            variant_id: v.id,
            product_id: p.product_id,
            stock_state: "in_stock",
            stock_quantity: 5,
            stock_observed_at: now,
            cost_currency: "EUR",
            // Product 2 costs more: a lower margin, so it is the weaker duplicate.
            cost_amount_minor: i === 0 ? "500" : "800",
            cost_includes_vat: true,
            cost_status: "valid",
            cost_observed_at: now,
          })
          await offerSvc.createSupplierCostHistories({
            supplier_id: SUP,
            offer_id: offer.id,
            external_variant_id: v.ext,
            new_currency: "EUR",
            new_amount_minor: i === 0 ? "500" : "800",
            cost_includes_vat: true,
            run_id: "ssrun_res",
            reason: "run",
          })
        }
      }

      const sync = container.resolve(SUPPLIER_SYNC_MODULE) as any
      for (const status of ["succeeded", "succeeded", "partial", "failed"]) {
        await sync.createSupplierSyncRuns({
          supplier_id: SUP,
          domain: "stock",
          kind: "stock_only",
          effective_kind: "stock_only",
          trigger: "manual",
          status,
          started_at: now,
          finished_at: now,
          counts: {},
          error_summary: {},
          source_meta: {},
          quarantine: [],
        })
      }
      for (const [i, id] of linkIds.slice(0, 2).entries()) {
        await sync.createProductQualityScores({
          link_id: id,
          supplier_id: SUP,
          product_id: products[i].product_id,
          score: 80,
          rules_version: "q1.2026-11-27",
          components: QUALITY,
          computed_at: now,
        })
      }
      // States 1-2 as `lifecycle:backfill` would write them.
      for (const id of linkIds) {
        await lifecycle.recordTransition({
          link_id: id,
          from: null,
          to: 1,
          actor: { actor_type: "system", actor_id: "backfill" },
          evidence_ref: id,
          rule_version: "backfill",
        })
        await lifecycle.recordTransition({
          link_id: id,
          from: 1,
          to: 2,
          actor: { actor_type: "system", actor_id: "backfill" },
          evidence_ref: id,
          rule_version: "backfill",
        })
      }

      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "research-routes@example.test" })
      userId = user.id
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [
            {
              provider: "emailpass",
              entity_id: "research-routes@example.test",
            },
          ],
          app_metadata: { user_id: user.id },
        })
      const token = generateJwtToken(
        {
          actor_id: user.id,
          actor_type: "user",
          auth_identity_id: identity.id,
          app_metadata: { user_id: user.id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
      admin = { headers: { authorization: `Bearer ${token}` } }
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "research test agent key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
    })

    const ROUTES: [string, string][] = [
      ["get", "/candidates"],
      ["post", "/candidates/generate"],
      ["post", "/candidates/score"],
      ["get", "/candidates/rcand_x"],
      ["post", "/candidates/rcand_x/assumptions"],
      ["post", "/reports"],
      ["get", "/reports"],
      ["get", "/reports/rrep_x"],
    ]

    it("answers 401 on every route without admin auth or with a publishable key; nothing under /store", async () => {
      const pk = { headers: { "x-publishable-api-key": seed.publishable_key } }
      for (const [m, p] of ROUTES) {
        for (const h of [{ headers: {} }, pk]) {
          const r = m === "get" ? await get(p, h) : await post(p, {}, h)
          expect([p, r.status]).toEqual([p, 401])
        }
      }
      expect(
        (await api.get("/store/ac/research/candidates", { ...ok, ...pk }))
          .status
      ).toBe(404)
    })

    it("rejects invalid bodies and queries with 400 and unknown IDs with 404", async () => {
      const cases: [string, string, unknown][] = [
        ["post", "/candidates/generate", { all: true }],
        ["post", "/candidates/score", { candidate_ids: [] }],
        ["post", "/candidates/score", { candidate_ids: ["bad id!"] }],
        ["post", "/candidates/score", { candidate_ids: "rcand_1" }],
        ["post", "/reports", { candidate_ids: ["x"], extra: 1 }],
        [
          "post",
          "/candidates/rcand_x/assumptions",
          { key: "demand", value: "high" },
        ],
        ["post", "/candidates/rcand_x/assumptions", { key: "cost_vat_basis" }],
        [
          "post",
          "/candidates/rcand_x/assumptions",
          { key: "cost_vat_basis", value: "net", entered_by: "x" },
        ],
        ["get", "/candidates?status=bogus", undefined],
        ["get", "/reports/rrep_x?format=pdf", undefined],
      ]
      for (const [m, p, b] of cases) {
        const r = m === "get" ? await get(p) : await post(p, b)
        expect([p, r.status, r.data.code]).toEqual([p, 400, "invalid_request"])
      }
      expect((await get("/candidates/rcand_nope")).status).toBe(404)
      expect((await get("/reports/rrep_nope")).status).toBe(404)
      expect(
        (await post("/candidates/score", { candidate_ids: ["rcand_nope"] }))
          .status
      ).toBe(404)
      const value = await post("/candidates/rcand_nope/assumptions", {
        key: "cost_vat_basis",
        value: "maybe",
      })
      expect([value.status, value.data.code]).toEqual([400, "invalid_request"])
      expect(
        (
          await post("/candidates/rcand_nope/assumptions", {
            key: "cost_vat_basis",
            value: "net",
          })
        ).status
      ).toBe(404)
    })

    it("lifecycle: sup-<id> products go 2 → 3 → 4, the duplicate is kept and disqualified, nothing in the catalogue changes", async () => {
      const before = await catalogueSnapshot()

      // Generation through the CLI entry point (system actor), then idempotent through the route.
      const cli = await researchGenerate({ container, args: [] } as any)
      expect(cli.created).toHaveLength(2)
      expect(cli.skipped).toMatchObject({ quality_not_scored: 1 })
      expect(cli.duplicates_marked).toHaveLength(1)
      // The CLI's system actor passes the lifecycle ID rules: each new
      // candidate has its 2 → 3 event.
      const cliEvents = (await lifecycle.events()).filter(
        (e) => e.to === 3 && e.actor_id === GENERATE_CLI_ACTOR_ID
      )
      expect(cliEvents.map((e) => e.evidence_ref).sort()).toEqual(
        [...cli.created].sort()
      )
      expect(cliEvents.every((e) => e.actor_type === "system")).toBe(true)
      const again = await post("/candidates/generate", {})
      expect(again.status).toBe(200)
      expect(again.data.created).toEqual([])
      expect(again.data.skipped.candidate_exists).toBe(2)

      const list = await get("/candidates")
      expect(list.data.label).toBe("research score, not a demand forecast")
      const cands = list.data.candidates
      expect(cands.map((c: any) => c.link_id).sort()).toEqual(
        linkIds.slice(0, 2).sort()
      )
      const root = cands.find((c: any) => !c.duplicate_of)
      const dup = cands.find((c: any) => c.duplicate_of)
      expect(dup.duplicate_of).toBe(root.id)
      expect(await lifecycle.state(linkIds[0])).toBe(3)
      expect(await lifecycle.state(linkIds[2])).toBe(2)

      // Scoring by an admin user.
      const scored = await post("/candidates/score", {})
      expect(scored.status).toBe(200)
      expect(scored.data.scoring_version).toBe("research-v1")
      expect(scored.data.scored).toEqual([
        {
          candidate_id: root.id,
          score_id: expect.any(String),
          total: expect.any(Number),
          confidence: "medium",
        },
      ])
      expect(scored.data.disqualified).toEqual([
        {
          candidate_id: dup.id,
          score_id: expect.any(String),
          codes: ["duplicate_of_better_candidate"],
        },
      ])
      expect(await lifecycle.state(root.link_id)).toBe(4)
      expect(await lifecycle.state(dup.link_id)).toBe(3)
      const ev = (await lifecycle.events()).find(
        (e) => e.link_id === root.link_id && e.to === 4
      )!
      expect(ev).toMatchObject({
        from: 3,
        evidence_ref: scored.data.scored[0].score_id,
        rule_version: "research-v1",
        actor_type: "admin",
        actor_id: userId,
      })

      // Real Medusa price 9.95 EUR (store prices include VAT) vs cost 5.00 EUR incl. VAT.
      const detail = await get(`/candidates/${root.id}`)
      const s = detail.data.scores[0]
      const margin = s.components.find((c: any) => c.id === "gross_margin")
      expect(margin).toMatchObject({
        value: 4974,
        evidence: "estimated",
        formula_id: "margin-v1",
      })
      // Verified values cite the stored rows and their timestamps (section 3).
      const rel = s.components.find((c: any) => c.id === "supplier_reliability")
      expect(rel).toMatchObject({
        value: 6250,
        evidence: "verified",
        source_ref: expect.stringMatching(
          /^supplier_sync_run:ssrun_\w+@\d{4}-/
        ),
      })
      expect(rel.sources).toHaveLength(4)
      expect(
        rel.sources.every(
          (x: any) =>
            x.table === "supplier_sync_run" && x.id.startsWith("ssrun_") && x.at
        )
      ).toBe(true)
      const stab = s.components.find((c: any) => c.id === "cost_stability")
      expect(stab).toMatchObject({
        value: 10000,
        evidence: "verified",
        source_ref: expect.stringMatching(
          /^supplier_cost_history:scost_\w+@\d{4}-/
        ),
      })
      expect(
        s.components.find((c: any) => c.id === "stock_availability")
      ).toMatchObject({ value: 10000, evidence: "supplier_reported" })
      expect(s.missing.map((m: any) => m.input)).toEqual([
        "demand",
        "competition",
        "conversion",
        "safety_legal_ip",
      ])
      expect(Number.isInteger(s.total)).toBe(true)

      // Assumptions: a secret API key (job or agent) is refused; an admin user records one.
      const denied = await post(
        `/candidates/${root.id}/assumptions`,
        { key: "cost_vat_basis", value: "net" },
        apiKey
      )
      expect(denied.status).toBe(403)
      const asm = await post(`/candidates/${root.id}/assumptions`, {
        key: "selling_price_eur_minor",
        value: "1999",
      })
      expect(asm.status).toBe(201)
      expect(asm.data.assumption).toMatchObject({
        entered_by: userId,
        unit: "EUR_minor",
        evidence: "assumed",
      })
      // A known Medusa price is not overridden by the assumption: same score, no new transition.
      const n = (await lifecycle.events()).length
      const rescored = await post("/candidates/score", {
        candidate_ids: [root.id],
      })
      expect(rescored.data.scored[0].total).toBe(scored.data.scored[0].total)
      expect((await lifecycle.events()).length).toBe(n)

      // An API-key actor may run scoring; it is recorded as an agent, never as a user.
      const byKey = await post(
        "/candidates/score",
        { candidate_ids: [root.id] },
        apiKey
      )
      expect(byKey.status).toBe(200)

      // A pending cost alert leaves the stored cost alone but lowers cost
      // stability: 4 → 3 → 4 on the new score; the same data again moves nothing.
      const offerSvc = container.resolve(SUPPLIER_OFFER_MODULE) as any
      const [rootOffer] = await offerSvc.listSupplierOffers({
        supplier_id: SUP,
        product_id: root.product_id,
      })
      const alert = await offerSvc.createSupplierPriceAlerts({
        supplier_id: SUP,
        offer_id: rootOffer.id,
        external_variant_id: rootOffer.external_variant_id,
        type: "cost_change_over_threshold",
        old_currency: "EUR",
        old_amount_minor: "500",
        new_currency: "EUR",
        new_amount_minor: "900",
        change_bp: "8000",
        pending: { currency: "EUR", amount_minor: "900" },
      })
      const m = (await lifecycle.events()).length
      // Re-scored through the CLI entry point: its system actor is recorded.
      const alerted = {
        data: await researchScore({ container, args: [root.id] } as any),
      }
      const newScore = alerted.data.scored[0].score_id
      expect(alerted.data.transitions).toEqual([
        { candidate_id: root.id, from: 4, to: 3 },
        { candidate_id: root.id, from: 3, to: 4 },
      ])
      expect(
        (await lifecycle.events())
          .slice(m)
          .map((e) => [e.from, e.to, e.evidence_ref, e.actor_id])
      ).toEqual([
        [4, 3, newScore, SCORE_CLI_ACTOR_ID],
        [3, 4, newScore, SCORE_CLI_ACTOR_ID],
      ])
      const after = (await get(`/candidates/${root.id}`)).data.scores.find(
        (x: any) => x.id === newScore
      )
      const stab2 = after.components.find((c: any) => c.id === "cost_stability")
      expect(stab2).toMatchObject({ value: 7500, evidence: "verified" })
      expect(stab2.sources.map((x: any) => x.id)).toContain(alert.id)
      expect(
        (await offerSvc.retrieveSupplierOffer(rootOffer.id)).cost_amount_minor
      ).toBe("500")
      const same = await post("/candidates/score", { candidate_ids: [root.id] })
      expect(same.data.transitions).toEqual([])
      expect((await lifecycle.events()).length).toBe(m + 2)

      // Report: stored JSON plus a rendering with evidence classes.
      const rep = await post("/reports", {})
      expect(rep.status).toBe(201)
      const id = rep.data.report.id
      const body = rep.data.report.body_json
      expect(body.label).toBe("research score, not a demand forecast")
      expect(body.ranked[0]).toMatchObject({ candidate_id: root.id, rank: 1 })
      expect(body.disqualified[0]).toMatchObject({ candidate_id: dup.id })
      const shown = await get(`/reports/${id}`)
      expect(shown.data.rendered).toContain(
        "research score, not a demand forecast"
      )
      const text = await get(`/reports/${id}?format=text`)
      expect(text.headers["content-type"]).toMatch(/text\/plain/)
      expect(text.data).toContain("safety/legal/IP: not checked [unknown]")
      expect(text.data).toMatch(
        /gross_margin \(weight 3000 bp\): 49\.74% \[estimated\]/
      )
      const reports = await get("/reports")
      expect(reports.data.reports.map((r: any) => r.id)).toContain(id)
      expect(reports.data.reports[0].body_json).toBeUndefined()

      // Score history is append-only; identical re-scores add no row (RS-L4),
      // and each row records who scored (RS-L3).
      const svc = container.resolve(PRODUCT_RESEARCH_MODULE) as any
      const history = await svc.listResearchScores({ candidate_id: root.id })
      expect(history).toHaveLength(2)
      expect(history.every((h: any) => h.actor_type && h.actor_id)).toBe(true)
      expect(same.data.scored[0].unchanged).toBe(true)
      expect(rescored.data.scored[0].unchanged).toBe(true)
      expect(
        (await svc.listResearchReports({ id }, { take: 1 }))[0]
      ).toMatchObject({ actor_type: "admin", actor_id: userId })

      // Research never publishes or changes a price, title or sales channel.
      expect(await catalogueSnapshot()).toBe(before)

      // The operator decides the two are different products: the next
      // generation clears the mark and the former duplicate is ranked.
      const catalogue = container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
      const [match] = await catalogue.listSupplierMatchCandidates({})
      const decided = await api.post(
        `/admin/ac/suppliers/match-candidates/${match.id}`,
        { decision: "different" },
        { ...ok, ...admin }
      )
      expect(decided.status).toBe(200)
      const regenerated = await post("/candidates/generate", {})
      expect(regenerated.data.duplicates_cleared).toEqual([dup.id])
      expect(
        (await get(`/candidates/${dup.id}`)).data.candidate.duplicate_of
      ).toBeNull()
      const ranked = await post("/candidates/score", {
        candidate_ids: [dup.id],
      })
      expect(ranked.data.disqualified).toEqual([])
      expect(ranked.data.scored[0].candidate_id).toBe(dup.id)
      expect(await lifecycle.state(dup.link_id)).toBe(4)
    })

    it("a second run while one is active gets 409 run_in_progress and works again after release (RS-L5)", async () => {
      const svc = container.resolve(PRODUCT_RESEARCH_MODULE) as any
      const lock = await svc.createResearchRunLocks({
        lock_key: "research_run:store",
        holder: "test",
        expires_at: new Date(Date.now() + 60_000),
      })
      for (const path of ["/candidates/generate", "/candidates/score"]) {
        const r = await post(path, {})
        expect(r.status).toBe(409)
        expect(r.data.code).toBe("run_in_progress")
      }
      // An expired lock left by a dead run is taken over.
      await svc.updateResearchRunLocks({
        id: lock.id,
        expires_at: new Date(Date.now() - 1000),
      })
      expect((await post("/candidates/generate", {})).status).toBe(200)
      expect(await svc.listResearchRunLocks({})).toHaveLength(0)
    })

    it("a third candidate matching both does not undo the operator's `different` decision (F-1)", async () => {
      // Link c gets a quality score, so it becomes a candidate, and is
      // proposed as the same product as both a and b.
      const sync = container.resolve(SUPPLIER_SYNC_MODULE) as any
      await sync.createProductQualityScores({
        link_id: linkIds[2],
        supplier_id: SUP,
        product_id: products[0].product_id,
        score: 80,
        rules_version: "q1.2026-11-27",
        components: QUALITY,
        computed_at: new Date(),
      })
      const catalogue = container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
      for (const other of [linkIds[0], linkIds[1]]) {
        await catalogue.createSupplierMatchCandidates({
          kind: "same_gtin",
          link_a_id: [other, linkIds[2]].sort()[0],
          link_b_id: [other, linkIds[2]].sort()[1],
          supplier_a_id: SUP,
          supplier_b_id: SUP,
          match_key: "04006381333948",
        })
      }
      const candidates = async () => {
        const all = (await get("/candidates")).data.candidates
        return linkIds.map((id) => all.find((c: any) => c.link_id === id))
      }

      const first = await post("/candidates/generate", {})
      expect(first.data.created).toHaveLength(3)
      let [a, b, c] = await candidates()
      expect([b.duplicate_of, c.duplicate_of]).toEqual([a.id, a.id])

      // The operator decides a and b are different products. b must leave
      // the group, although c still matches both.
      const [ab] = await catalogue.listSupplierMatchCandidates({
        link_a_id: linkIds[0],
        link_b_id: linkIds[1],
      })
      const decided = await api.post(
        `/admin/ac/suppliers/match-candidates/${ab.id}`,
        { decision: "different" },
        { ...ok, ...admin }
      )
      expect(decided.status).toBe(200)
      const regenerated = await post("/candidates/generate", {})
      expect(regenerated.data.duplicates_cleared).toEqual([b.id])
      expect(regenerated.data.duplicates_marked).toEqual([])
      ;[a, b, c] = await candidates()
      expect(b.duplicate_of).toBeNull()
      expect(c.duplicate_of).toBe(a.id)

      // b costs more than a, so as a duplicate of a it would be
      // disqualified; on its own it is ranked and can reach validation.
      const ranked = await post("/candidates/score", {
        candidate_ids: [b.id],
      })
      expect(ranked.data.disqualified).toEqual([])
      expect(ranked.data.scored[0].candidate_id).toBe(b.id)
      expect(await lifecycle.state(b.link_id)).toBe(4)
    })
  },
})
