import { MedusaService } from "@medusajs/framework/utils"
import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import {
  subjectKey as hmacKey,
  tokenHash,
} from "../../../lib/marketing-ops/consent"
import { Migration20261211225703 } from "../migrations/Migration20261211225703"

const subjectKey = (store: string, address: string) =>
  hmacKey(store, address, "k".repeat(32))
import Campaign from "../models/campaign"
import CampaignEvent from "../models/campaign-event"
import Creative from "../models/creative"
import MarketingConsent from "../models/marketing-consent"
import MarketingPlan from "../models/marketing-plan"
import MarketingProposal from "../models/marketing-proposal"
import ProviderConversion from "../models/provider-conversion"
import Suppression from "../models/suppression"
import type MarketingOpsModuleService from "../service"

jest.setTimeout(120000)

const MODELS = {
  MarketingPlan,
  Campaign,
  CampaignEvent,
  MarketingConsent,
  Suppression,
  ProviderConversion,
  Creative,
  MarketingProposal,
}

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number }
  }
  throw new Error("did not throw")
}

const A = "sc_store_a"
const B = "sc_store_b"
const admin = { type: "admin" as const, id: "author_1" }
const system = { type: "system" as const, id: "test" }
const customer = { type: "customer" as const, id: "double_opt_in_link" }

moduleIntegrationTestRunner<MarketingOpsModuleService>({
  moduleName: "marketing_ops",
  resolve: "./src/modules/marketing-ops",
  moduleModels: Object.values(MODELS),
  testSuite: ({ service, MikroOrmWrapper }) => {
    let seq = 0
    const plan = async (store = A, over: Record<string, unknown> = {}) =>
      (
        await service.createPlan(
          store,
          {
            product_id: "prod_1",
            link_id: "link_1",
            variant_id: "var_1",
            market: "nl",
            objective: "sales",
            channels: ["google_ads", "email"],
            economics: { currency: "eur", break_even_cac_minor: 900 },
            validation_run_id: "vrun_1",
            idempotency_key: `plan-${++seq}`,
            ...over,
          } as never,
          admin
        )
      ).plan
    const creative = (
      store: string,
      plan_id: string,
      passed = true,
      channel = "google_ads"
    ) =>
      service.createCreative(
        store,
        {
          plan_id,
          channel,
          locale: "nl-NL",
          headline: "Linen tote",
          body: "Made of linen.",
          claims: [{ key: "material", value: "linen" }],
          origin: "human",
          source_facts: { material: "linen" },
          facts_hash: "a".repeat(64),
          check: { passed, findings: [] },
        } as never,
        admin
      )
    const approvedSetup = async (store = A) => {
      const p = await plan(store)
      await service.decidePlan(store, p.id, "approved", "user_1")
      const c = await creative(store, p.id)
      await service.decideCreative(store, c.id, "approved", "user_1")
      return { p, c }
    }
    const campaign = async (store = A, over: Record<string, unknown> = {}) => {
      const { p, c } = await approvedSetup(store)
      return (
        await service.createCampaign(
          store,
          {
            plan_id: p.id,
            channel: "google_ads",
            name: "Test campaign",
            daily_minor: 1000,
            currency: "eur",
            start_day: "2026-12-12",
            end_day: "2026-12-21",
            creative_ids: [c.id],
            adapter_id: "mock_google_ads",
            idempotency_key: `camp-${++seq}`,
            ...over,
          } as never,
          admin
        )
      ).campaign
    }

    describe("marketing_ops storage", () => {
      it.each(
        Object.keys(MODELS).flatMap((m) => {
          const plural =
            m === "MarketingConsent" ? "MarketingConsents" : `${m}s`
          return ["create", "update", "delete", "softDelete", "restore"].map(
            (op) => `${op}${plural}`
          )
        })
      )("%s throws write_forbidden", async (name) => {
        const base = MedusaService(MODELS)
        expect(typeof (base.prototype as any)[name]).toBe("function")
        const e = await failure((service as any)[name]({}))
        expect(e).toMatchObject({ code: "write_forbidden", status: 403 })
      })

      describe("plans", () => {
        it("creates once per idempotency key and isolates stores", async () => {
          const p = await plan(A, { idempotency_key: "same" })
          const again = await service.createPlan(
            A,
            {
              product_id: "prod_2",
              link_id: "link_2",
              variant_id: "var_2",
              market: "de",
              objective: "traffic",
              channels: ["meta_ads"],
              economics: {},
              validation_run_id: "vrun_2",
              idempotency_key: "same",
            },
            admin
          )
          expect(again).toMatchObject({
            created: false,
            plan: { id: p.id, product_id: "prod_1" },
          })
          expect(p).toMatchObject({
            status: "draft",
            kind: "simulation",
            created_by: "admin:author_1",
          })
          expect(await failure(service.getPlan(B, p.id))).toMatchObject({
            code: "plan_not_found",
            status: 404,
          })
          expect(
            await failure(service.decidePlan(B, p.id, "approved", "user_1"))
          ).toMatchObject({ status: 404 })
          const other = await plan(B, { idempotency_key: "same" })
          expect(other.id).not.toBe(p.id)
          const listed = await service.listPlans(A, { product_id: "prod_1" })
          expect(listed.plans.every((x) => x.store_id === A)).toBe(true)
        })

        it("approves a draft once and retires", async () => {
          const p = await plan()
          const ok = await service.decidePlan(A, p.id, "approved", "user_1")
          expect(ok).toMatchObject({
            status: "approved",
            approved_by: "user_1",
          })
          expect(
            await failure(service.decidePlan(A, p.id, "approved", "user_1"))
          ).toMatchObject({
            code: "invalid_plan_status",
            status: 409,
          })
          expect(
            (await service.decidePlan(A, p.id, "retired", "user_2")).status
          ).toBe("retired")
          expect(await failure(creative(A, p.id))).toMatchObject({
            code: "plan_retired",
          })
        })

        it("rejects invalid input", async () => {
          expect(
            await failure(plan(A, { channels: ["search_console"] }))
          ).toMatchObject({
            code: "invalid_data",
            status: 400,
          })
        })
      })

      describe("creatives", () => {
        it("stores provenance; only a checked creative can be approved", async () => {
          const p = await plan()
          const bad = await creative(A, p.id, false)
          expect(bad).toMatchObject({
            status: "draft",
            drafted_by_type: "admin",
            drafted_by_id: "author_1",
            product_id: "prod_1",
          })
          expect(
            await failure(
              service.decideCreative(A, bad.id, "approved", "user_1")
            )
          ).toMatchObject({
            code: "claims_check_failed",
            status: 409,
          })
          const good = await creative(A, p.id, true)
          expect(good.status).toBe("checked")
          expect(
            await failure(
              service.decideCreative(B, good.id, "approved", "user_1")
            )
          ).toMatchObject({ status: 404 })
          expect(
            await service.decideCreative(A, good.id, "approved", "user_1")
          ).toMatchObject({
            status: "approved",
            decided_by: "user_1",
          })
          expect(
            await failure(
              service.decideCreative(A, good.id, "rejected", "user_1")
            )
          ).toMatchObject({
            code: "invalid_creative_status",
          })
          expect(
            (await service.decideCreative(A, bad.id, "rejected", "user_1"))
              .status
          ).toBe("rejected")
          expect((await service.creativesOfPlan(A, p.id)).length).toBe(2)
          expect(await service.creativesOfPlan(B, p.id)).toEqual([])
        })
      })

      describe("campaigns", () => {
        it("needs an approved plan, its channel, currency and approved creatives", async () => {
          const p = await plan()
          const c = await creative(A, p.id)
          const input = {
            plan_id: p.id,
            channel: "google_ads",
            name: "x",
            daily_minor: 1000,
            currency: "eur",
            start_day: "2026-12-12",
            end_day: "2026-12-13",
            creative_ids: [c.id],
            adapter_id: "mock_google_ads",
            idempotency_key: "k1",
          } as never
          expect(
            await failure(service.createCampaign(A, input, admin))
          ).toMatchObject({ code: "plan_not_approved" })
          await service.decidePlan(A, p.id, "approved", "user_1")
          expect(
            await failure(service.createCampaign(A, input, admin))
          ).toMatchObject({ code: "creative_not_approved" })
          await service.decideCreative(A, c.id, "approved", "user_1")
          expect(
            await failure(
              service.createCampaign(
                A,
                { ...(input as object), channel: "meta_ads" } as never,
                admin
              )
            )
          ).toMatchObject({ code: "channel_not_in_plan" })
          expect(
            await failure(
              service.createCampaign(
                A,
                { ...(input as object), currency: "usd" } as never,
                admin
              )
            )
          ).toMatchObject({ code: "currency_mismatch" })
          expect(
            await failure(
              service.createCampaign(
                A,
                { ...(input as object), end_day: "2027-06-01" } as never,
                admin
              )
            )
          ).toMatchObject({ code: "invalid_range" })
          expect(
            await failure(service.createCampaign(B, input, admin))
          ).toMatchObject({ status: 404 })
          const first = await service.createCampaign(A, input, admin)
          expect(first.campaign).toMatchObject({
            status: "draft",
            provider_key: `camp:${first.campaign.id}:v1`,
            kind: "simulation",
            attempts: [],
            budget_versions: [],
            governance_seq: 0,
          })
          expect((await service.createCampaign(A, input, admin)).created).toBe(
            false
          )
        })

        it("moves only along the 8.1 machine, conditional on the read status", async () => {
          const c = await campaign()
          const moved = await service.applyCampaign(A, c.id, {
            expect_status: "draft",
            to: "awaiting_review",
            event: { type: "submitted_for_review", actor: admin },
          })
          expect(moved.status).toBe("awaiting_review")
          expect(
            await failure(
              service.applyCampaign(A, c.id, {
                expect_status: "draft",
                to: "awaiting_review",
                event: { type: "x", actor: admin },
              })
            )
          ).toMatchObject({ code: "state_conflict", status: 409 })
          expect(
            await failure(
              service.applyCampaign(A, c.id, {
                expect_status: "awaiting_review",
                to: "active",
                event: { type: "x", actor: admin },
              })
            )
          ).toMatchObject({ code: "invalid_transition", status: 409 })
          expect(
            await failure(
              service.applyCampaign(B, c.id, {
                expect_status: "awaiting_review",
                to: "cancelled",
                event: { type: "x", actor: admin },
              })
            )
          ).toMatchObject({ status: 404 })
          const patched = await service.applyCampaign(A, c.id, {
            expect_status: "awaiting_review",
            expect_governance_seq: 0,
            patch: {
              governance_seq: 1,
              attempts: [
                {
                  attempt: 1,
                  idempotency_key: c.provider_key,
                  result: "in_flight",
                },
              ],
            },
            event: { type: "note", actor: system },
          })
          expect(patched).toMatchObject({
            status: "awaiting_review",
            governance_seq: 1,
          })
          expect(patched.attempts).toHaveLength(1)
          expect(
            await failure(
              service.applyCampaign(A, c.id, {
                expect_status: "awaiting_review",
                expect_governance_seq: 0,
                patch: { governance_seq: 1 },
                event: { type: "note", actor: system },
              })
            )
          ).toMatchObject({ code: "state_conflict" })
          await service.recordCampaignEvent(A, c.id, {
            type: "drift.checked",
            actor: system,
            data: { ok: true },
          })
          const history = await service.campaignHistory(A, c.id)
          expect(history.map((e) => e.type)).toEqual([
            "created",
            "submitted_for_review",
            "note",
            "drift.checked",
          ])
          expect(await failure(service.campaignHistory(B, c.id))).toMatchObject(
            { status: 404 }
          )
          const found = await service.findCampaigns(A, {
            status: ["awaiting_review"],
          })
          expect(found.campaigns.map((x) => x.id)).toContain(c.id)
          expect(
            (await service.findCampaigns(B, {})).campaigns.find(
              (x) => x.id === c.id
            )
          ).toBeUndefined()
        })

        it("lets only one of two concurrent changes from the same status win", async () => {
          const c = await campaign()
          const results = await Promise.allSettled(
            [1, 2, 3, 4, 5].map(() =>
              service.applyCampaign(A, c.id, {
                expect_status: "draft",
                expect_governance_seq: 0,
                to: "awaiting_review",
                patch: { governance_seq: 1 },
                event: { type: "race", actor: system },
              })
            )
          )
          expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(
            1
          )
        })
      })

      describe("consent and suppression", () => {
        const token = "tok_test_1"
        it("lists the consent history of a subject, scoped to the store", async () => {
          const s = subjectKey(A, "history@example.test")
          await service.consentStep(
            A,
            s,
            "marketing_email",
            { kind: "request", token_hash: tokenHash("tok_hist") },
            system,
            "form_v1"
          )
          const h = await service.consentHistory(A, [s])
          expect(h).toHaveLength(1)
          expect(h[0]).toMatchObject({
            purpose: "marketing_email",
            status: "pending",
          })
          expect(JSON.stringify(h)).not.toContain("history@example.test")
          expect(await service.consentHistory(B, [s])).toEqual([])
          expect(await service.consentHistory(A, [])).toEqual([])
        })

        it("runs double opt-in and never confirms with a wrong token", async () => {
          const s = subjectKey(A, "person@example.test")
          expect(
            await service.consentStep(
              A,
              s,
              "marketing_email",
              { kind: "request", token_hash: tokenHash(token) },
              system,
              "form_v1"
            )
          ).toEqual({ status: "pending", written: true })
          expect(
            (
              await service.consentStatuses(A, [s], "marketing_email", true)
            ).get(s)
          ).toBe("pending")
          expect(
            await failure(
              service.consentStep(
                A,
                s,
                "marketing_email",
                { kind: "confirm", token: "wrong" },
                customer
              )
            )
          ).toMatchObject({ code: "invalid_token", status: 400 })
          expect(
            await failure(
              service.consentStep(
                B,
                s,
                "marketing_email",
                { kind: "confirm", token },
                customer
              )
            )
          ).toMatchObject({ code: "not_pending" })
          expect(
            await service.consentStep(
              A,
              s,
              "marketing_email",
              { kind: "confirm", token },
              customer
            )
          ).toEqual({
            status: "confirmed",
            written: true,
          })
          // A second signup never re-opens a confirmed consent.
          expect(
            await service.consentStep(
              A,
              s,
              "marketing_email",
              { kind: "request", token_hash: tokenHash("t2") },
              system
            )
          ).toEqual({ status: "confirmed", written: false })
          expect(
            (await service.consentStatuses(B, [s], "marketing_email", true))
              .size
          ).toBe(0)
        })

        it("unsubscribe suppresses and withdraws in one step, idempotently", async () => {
          const s = subjectKey(A, "other@example.test")
          await service.consentStep(
            A,
            s,
            "marketing_email",
            { kind: "request", token_hash: tokenHash("x") },
            system
          )
          await service.consentStep(
            A,
            s,
            "marketing_email",
            { kind: "confirm", token: "x" },
            customer
          )
          expect(
            await service.unsubscribe(A, s, "unsubscribe_link", system)
          ).toEqual({ suppressed: true, status: "withdrawn" })
          expect(
            await service.unsubscribe(A, s, "unsubscribe_link", system)
          ).toEqual({ suppressed: false, status: "withdrawn" })
          expect([...(await service.suppressedKeys(A, [s]))]).toEqual([s])
          expect((await service.suppressedKeys(B, [s])).size).toBe(0)
          expect(await service.suppress(A, s, "complaint", admin)).toEqual({
            created: false,
          })
          expect(
            (await service.consentStatuses(A, [s], "marketing_email")).get(s)
          ).toBe("withdrawn")
        })

        it("a later hard bounce upgrades a weaker reason, never the reverse (IR-W2-102 M2)", async () => {
          const s = `msub_${"c".repeat(64)}`
          expect(await service.suppress(A, s, "complaint", admin)).toEqual({
            created: true,
          })
          expect(await service.isHardBounced(A, s)).toBe(false)
          expect(await service.suppress(A, s, "hard_bounce", admin)).toEqual({
            created: false,
          })
          expect(await service.isHardBounced(A, s)).toBe(true)
          expect(await service.isHardBounced(B, s)).toBe(false)
          await service.suppress(A, s, "complaint", admin)
          expect(await service.isHardBounced(A, s)).toBe(true)
        })

        it("serialises concurrent steps per subject", async () => {
          const s = subjectKey(A, "race@example.test")
          const rs = await Promise.all(
            Array.from({ length: 8 }, (_, i) =>
              service.consentStep(
                A,
                s,
                "marketing_email",
                { kind: "request", token_hash: tokenHash(`t${i}`) },
                system
              )
            )
          )
          expect(rs.every((r) => r.status === "pending")).toBe(true)
          expect(
            (
              await service.consentStatuses(A, [s], "marketing_email", true)
            ).get(s)
          ).toBe("pending")
        })

        it("SEC-0915-21: an admin, a secret API key or an agent never confirms; only the customer link does", async () => {
          const s = subjectKey(A, "poc21@example.test")
          await service.consentStep(
            A,
            s,
            "marketing_email",
            { kind: "request", token_hash: tokenHash(token) },
            admin,
            "form_v1"
          )
          // PoC: before the fix, a system actor (secret API key) holding the token recorded `confirmed`.
          for (const who of [
            admin,
            system,
            { type: "agent" as const, id: "a1" },
          ]) {
            expect(
              await failure(
                service.consentStep(
                  A,
                  s,
                  "marketing_email",
                  { kind: "confirm", token },
                  who
                )
              )
            ).toMatchObject({ code: "confirmation_customer_only", status: 403 })
          }
          expect(
            (
              await service.consentStatuses(A, [s], "marketing_email", true)
            ).get(s)
          ).toBe("pending")
          // A customer only confirms: no request, no withdrawal through this path.
          expect(
            await failure(
              service.consentStep(
                A,
                s,
                "marketing_email",
                { kind: "request", token_hash: tokenHash("c") },
                customer
              )
            )
          ).toMatchObject({ code: "invalid_actor", status: 400 })
          expect(
            await service.consentStep(
              A,
              s,
              "marketing_email",
              { kind: "confirm", token },
              customer
            )
          ).toEqual({
            status: "confirmed",
            written: true,
          })
        })

        it("SEC-0915-21: a confirmation recorded by anyone but the customer never counts", async () => {
          const s = subjectKey(A, "legacy@example.test")
          const sql = (q: string, params: unknown[] = []) =>
            MikroOrmWrapper.forkManager().execute(q, params)
          // A row as the old admin confirm route wrote it.
          await sql(
            `insert into "marketing_consent" ("id", "store_id", "subject_key", "purpose", "status", "source", "token_hash", "evidence_ref", "recorded_by", "recorded_at", "simulated")
             values ('mcons_legacy', ?, ?, 'marketing_email', 'confirmed', 'double_opt_in_confirmation', null, null, 'admin:user_1', now(), false)`,
            [A, s]
          )
          expect(
            (await service.consentStatuses(A, [s], "marketing_email")).get(s)
          ).toBe("pending")
          // Not confirmable without a fresh request, and a new request opens a real one.
          expect(
            await failure(
              service.consentStep(
                A,
                s,
                "marketing_email",
                { kind: "confirm", token },
                customer,
                null,
                false
              )
            )
          ).toMatchObject({ code: "not_pending" })
          expect(
            await service.consentStep(
              A,
              s,
              "marketing_email",
              { kind: "request", token_hash: tokenHash("fresh") },
              admin,
              null,
              false
            )
          ).toEqual({ status: "pending", written: true })
          expect(
            await service.consentStep(
              A,
              s,
              "marketing_email",
              { kind: "confirm", token: "fresh" },
              customer,
              null,
              false
            )
          ).toEqual({
            status: "confirmed",
            written: true,
          })
          expect(
            (await service.consentStatuses(A, [s], "marketing_email")).get(s)
          ).toBe("confirmed")
        })

        it("rejects malformed subject keys and evidence refs", async () => {
          expect(
            await failure(
              service.consentStep(
                A,
                "person@example.test",
                "marketing_email",
                { kind: "withdraw", source: "admin_withdrawal" },
                admin
              )
            )
          ).toMatchObject({ status: 400 })
          expect(
            await failure(
              service.consentStep(
                A,
                subjectKey(A, "a@b.test"),
                "marketing_email",
                { kind: "withdraw", source: "admin_withdrawal" },
                admin,
                "has space"
              )
            )
          ).toMatchObject({ status: 400 })
        })
      })

      describe("sweep paging (SEC-0915-22)", () => {
        it("pages through every store's campaigns that still need work, oldest first, each once", async () => {
          const sql = (q: string, params: unknown[] = []) =>
            MikroOrmWrapper.forkManager().execute(q, params)
          const seed = await campaign(A)
          const cols: string[] = (
            await sql(
              `select column_name from information_schema.columns where table_name = 'marketing_campaign' order by ordinal_position`
            )
          ).map((r: any) => r.column_name)
          const override: Record<string, string> = {
            id: `'mcamp_sw_' || lpad(g::text, 4, '0')`,
            store_id: `case when g % 2 = 0 then '${A}' else '${B}' end`,
            status: `(array['active', 'paused', 'paused', 'completed', 'draft', 'cancelled'])[g % 6 + 1]`,
            budget_versions: `case when g % 6 in (1, 3) then '[{"version": 1, "state": "committed"}]'::jsonb else '[{"version": 1, "state": "confirmed"}]'::jsonb end`,
            idempotency_key: `'sw-' || g`,
            provider_key: `'pk-sw-' || g`,
            // Pairs share a created_at, so the id breaks ties; microseconds stay in the cursor.
            created_at: `timestamptz '2026-01-01 00:00:00.123456+00' + ((g / 2) || ' seconds')::interval`,
          }
          await sql(
            `insert into "marketing_campaign" (${cols.map((c) => `"${c}"`).join(", ")})
             select ${cols.map((c) => override[c] ?? `"${c}"`).join(", ")}
             from "marketing_campaign", generate_series(1, 300) g where "id" = ?`,
            [seed.id]
          )
          // Needs work: active (g%6=0), paused with a committed version (1), completed with one (3).
          const expected = Array.from({ length: 300 }, (_, i) => i + 1)
            .filter((g) => [0, 1, 3].includes(g % 6))
            .map((g) => `mcamp_sw_${String(g).padStart(4, "0")}`)
          const seen: string[] = []
          let cursor: string | null = null
          let pages = 0
          do {
            const page: { campaigns: { id: string }[]; next: string | null } =
              await service.sweepPage(cursor, 40)
            seen.push(...page.campaigns.map((c) => c.id))
            cursor = page.next
            pages++
          } while (cursor !== null && pages < 20)
          expect(seen).toEqual(expected)
          expect(seen.length).toBe(150)
          expect(new Set(seen).size).toBe(seen.length)
          // The seed is a draft: never swept. A bad cursor is refused.
          expect(seen).not.toContain(seed.id)
          expect(
            await failure(service.sweepPage("no-separator", 10))
          ).toMatchObject({ status: 400 })
        })
      })

      describe("review fixes", () => {
        it("refuses self-approval of plans and creatives (four-eyes)", async () => {
          const p = await plan()
          expect(
            await failure(service.decidePlan(A, p.id, "approved", "author_1"))
          ).toMatchObject({
            code: "self_approval_forbidden",
            status: 403,
          })
          // The author may still retire their own draft.
          const q = await plan()
          expect(
            (await service.decidePlan(A, q.id, "retired", "author_1")).status
          ).toBe("retired")
          await service.decidePlan(A, p.id, "approved", "user_1")
          const c = await creative(A, p.id)
          expect(
            await failure(
              service.decideCreative(A, c.id, "approved", "author_1")
            )
          ).toMatchObject({
            code: "self_approval_forbidden",
            status: 403,
          })
          expect(
            (await service.decideCreative(A, c.id, "approved", "user_1")).status
          ).toBe("approved")
          const d = await creative(A, p.id)
          expect(
            (await service.decideCreative(A, d.id, "rejected", "author_1"))
              .status
          ).toBe("rejected")
        })

        it("lets the author self-confirm a plan or creative only after the cooling-off (B168-04b)", async () => {
          const sql = (q: string, params: unknown[] = []) =>
            MikroOrmWrapper.forkManager().execute(q, params)
          const self = { self_confirmed: true }
          const p = await plan()
          expect(
            await failure(
              service.decidePlan(A, p.id, "approved", "author_1", self)
            )
          ).toMatchObject({ code: "cooling_off_active", status: 409 })
          await sql(
            `update "marketing_plan" set "created_at" = now() - interval '11 minutes' where "id" = ?`,
            [p.id]
          )
          expect(
            (await service.decidePlan(A, p.id, "approved", "author_1", self))
              .status
          ).toBe("approved")
          const c = await creative(A, p.id)
          expect(
            await failure(
              service.decideCreative(A, c.id, "approved", "author_1", self)
            )
          ).toMatchObject({ code: "cooling_off_active", status: 409 })
          await sql(
            `update "marketing_creative" set "created_at" = now() - interval '11 minutes' where "id" = ?`,
            [c.id]
          )
          expect(
            (
              await service.decideCreative(
                A,
                c.id,
                "approved",
                "author_1",
                self
              )
            ).status
          ).toBe("approved")
        })

        it("a confirm follows its request row's flag, whatever flag the confirm call carries (AG-013-20)", async () => {
          for (const [reqSim, confSim] of [
            [false, true],
            [true, false],
          ] as const) {
            const s = subjectKey(A, `follow-${reqSim}@example.test`)
            await service.consentStep(
              A,
              s,
              "marketing_email",
              { kind: "request", token_hash: tokenHash("t") },
              system,
              null,
              reqSim
            )
            expect(
              await service.consentStep(
                A,
                s,
                "marketing_email",
                { kind: "confirm", token: "t" },
                customer,
                null,
                confSim
              )
            ).toEqual({ status: "confirmed", written: true })
            // Real request -> real confirm (live read sees it); simulated -> invisible to live reads.
            expect(
              (await service.consentStatuses(A, [s], "marketing_email")).has(s)
            ).toBe(!reqSim)
          }
        })

        it("marks mock consent simulated; live reads and live steps ignore it, withdrawals are real", async () => {
          const s = subjectKey(A, "sim@example.test")
          await service.consentStep(
            A,
            s,
            "marketing_email",
            { kind: "request", token_hash: tokenHash("t") },
            system,
            null,
            true
          )
          await service.consentStep(
            A,
            s,
            "marketing_email",
            { kind: "confirm", token: "t" },
            customer,
            null,
            true
          )
          expect(
            (
              await service.consentStatuses(A, [s], "marketing_email", true)
            ).get(s)
          ).toBe("confirmed")
          expect(
            (await service.consentStatuses(A, [s], "marketing_email")).has(s)
          ).toBe(false)
          // A live signup does not see the simulated confirmation.
          expect(
            await service.consentStep(
              A,
              s,
              "marketing_email",
              { kind: "request", token_hash: tokenHash("live") },
              system,
              null,
              false
            )
          ).toEqual({ status: "pending", written: true })
          expect(
            (await service.consentStatuses(A, [s], "marketing_email")).get(s)
          ).toBe("pending")
          // A withdrawal reads every row and is never simulated.
          await service.unsubscribe(A, s, "unsubscribe_link", system)
          expect(
            (await service.consentStatuses(A, [s], "marketing_email")).get(s)
          ).toBe("withdrawn")
          expect(
            (
              await service.consentStatuses(A, [s], "marketing_email", true)
            ).get(s)
          ).toBe("withdrawn")
          expect(
            await failure(
              service.consentStep(
                A,
                s,
                "marketing_email",
                { kind: "withdraw", source: "admin_withdrawal" },
                admin,
                null,
                "yes" as never
              )
            )
          ).toMatchObject({ status: 400 })
        })

        it("keeps consent and campaign events append-only at the database level", async () => {
          const sql = (q: string, params: unknown[] = []) =>
            MikroOrmWrapper.forkManager().execute(q, params)
          const m = new Migration20261211225703({} as never, {} as never)
          await m.up()
          const queries = (m.getQueries() as unknown as string[]).filter((q) =>
            /trigger|function/i.test(q)
          )
          for (const q of queries) await sql(q)
          try {
            const s = subjectKey(A, "trigger@example.test")
            await service.consentStep(
              A,
              s,
              "marketing_email",
              { kind: "request", token_hash: tokenHash("x") },
              system
            )
            const c = await campaign()
            for (const table of [
              "marketing_consent",
              "marketing_campaign_event",
            ]) {
              await expect(
                sql(
                  `update "${table}" set "store_id" = ? where "store_id" = ?`,
                  [B, A]
                )
              ).rejects.toThrow(/append_only/)
              await expect(
                sql(`delete from "${table}" where "store_id" = ?`, [A])
              ).rejects.toThrow(/append_only/)
              await expect(sql(`truncate "${table}"`)).rejects.toThrow(
                /append_only/
              )
            }
            // Inserts still work.
            await service.consentStep(
              A,
              s,
              "marketing_email",
              { kind: "withdraw", source: "admin_withdrawal" },
              admin
            )
            expect(
              (await service.campaignHistory(A, c.id)).length
            ).toBeGreaterThan(0)
          } finally {
            for (const table of [
              "marketing_consent",
              "marketing_campaign_event",
            ]) {
              await sql(
                `drop trigger if exists "${table}_append_only" on "${table}"`
              )
              await sql(
                `drop trigger if exists "${table}_no_truncate" on "${table}"`
              )
            }
          }
        })
      })

      describe("provider conversions", () => {
        it("stores aggregates once per key and one claim per campaign and order", async () => {
          const c = await campaign()
          const agg = {
            campaign_id: c.id,
            channel: "google_ads",
            period_from: "2026-12-12",
            period_to: "2026-12-12",
            conversions: 3,
            value_minor: 9000,
            currency: "eur",
            kind: "mock" as const,
            idempotency_key: `agg:${c.id}:2026-12-12`,
            observed_at: new Date(),
          }
          expect(await service.recordProviderAggregate(A, agg)).toEqual({
            created: true,
          })
          expect(await service.recordProviderAggregate(A, agg)).toEqual({
            created: false,
          })
          expect(
            await failure(service.recordProviderAggregate(B, agg))
          ).toMatchObject({ status: 404 })
          const claim = {
            campaign_id: c.id,
            channel: "google_ads",
            order_id: "order_1",
            value_minor: 3000,
            currency: "eur",
            kind: "mock" as const,
            observed_at: new Date(),
          }
          expect(await service.recordOrderClaim(A, claim)).toEqual({
            created: true,
          })
          expect(await service.recordOrderClaim(A, claim)).toEqual({
            created: false,
          })
          const rows = await service.providerConversions(A, {
            campaign_ids: [c.id],
          })
          expect(rows.map((r) => [r.record_type, r.source])).toEqual([
            ["aggregate", "provider_reported"],
            ["order_claim", "provider_reported"],
          ])
          expect(
            await service.providerConversions(B, { campaign_ids: [c.id] })
          ).toEqual([])
          expect(
            await service.providerConversions(A, { campaign_ids: [] })
          ).toEqual([])
        })
      })

      describe("proposals", () => {
        it("stores only proposals that do not execute", async () => {
          const p = await plan()
          expect(
            await failure(
              service.addProposal(
                A,
                {
                  plan_id: p.id,
                  type: "experiment",
                  body: { status: "proposal", executes: true },
                },
                admin
              )
            )
          ).toMatchObject({ status: 400 })
          const ok = await service.addProposal(
            A,
            {
              plan_id: p.id,
              type: "experiment",
              body: { status: "proposal", executes: false },
            },
            admin
          )
          expect(ok).toMatchObject({ status: "proposal", type: "experiment" })
          expect(
            await failure(
              service.addProposal(
                B,
                {
                  plan_id: p.id,
                  type: "experiment",
                  body: { status: "proposal", executes: false },
                },
                admin
              )
            )
          ).toMatchObject({ status: 404 })
          expect((await service.listProposals(A, p.id)).length).toBe(1)
          expect(await service.listProposals(B, p.id)).toEqual([])
        })
      })
    })
  },
})
