import { asValue } from "@medusajs/framework/awilix"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  createApiKeysWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../helpers"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../src/lib/ops/exception-port"
import {
  GOVERNANCE_PORT_KEY,
  type Authorization,
  type AuthorizeRequest,
  type GovernancePort,
} from "../../src/lib/ops/governance-port"
import {
  MockChannelAdapter,
  type CampaignScript,
} from "../../src/lib/marketing-channels/mock"
import { ChannelError } from "../../src/lib/marketing-channels/errors"
import type {
  CampaignRef,
  DateRange,
  SpendReport,
} from "../../src/lib/marketing-channels/types"
import type { ValidationFacts } from "../../src/lib/marketing-ops/plan"
import type { VerifiedOrder } from "../../src/lib/marketing-ops/attribution"
import {
  consentHashKey,
  subjectKey as hmacKey,
} from "../../src/lib/marketing-ops/consent"

const subjectKey = (store: string, address: string) =>
  hmacKey(store, address, consentHashKey()!)
import { setBootMailIsLiveForTest } from "../../src/lib/marketing-ops/mail-boot"
import { MARKETING_OPS_MODULE } from "../../src/modules/marketing-ops"
import marketingOpsSync from "../../src/jobs/marketing-ops-sync"
import {
  MARKETING_ADAPTERS_KEY,
  MARKETING_CLOCK_KEY,
  MARKETING_MAILER_KEY,
  MARKETING_ORDER_FACTS_KEY,
  MARKETING_PRODUCT_FACTS_KEY,
  MARKETING_VALIDATION_FACTS_KEY,
  MockMailOutbox,
} from "../../src/workflows/marketing-ops/sources"

/**
 * Marketing admin API (commerce-operations.md 8.3 DRAFT, brief AG-013-02):
 * the real module, routes and workflows with fake ports bound in the app
 * container (governance and exceptions, proving the bound ports are the ones
 * used; validation, product and order facts with synthetic data; scriptable
 * mock adapters, a mock outbox and a fixed clock). No ad platform, mailbox,
 * payment or real person is involved.
 */

applyTestEnv()
process.env.MARKETING_ADMIN_RATE_LIMIT = "100000"
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/marketing"
const DAY_MS = 86_400_000

class FakeGovernance implements GovernancePort {
  decide: (req: AuthorizeRequest) => "allow" | "deny" | "require_approval" =
    () => "allow"
  calls: AuthorizeRequest[] = []
  confirms: { key: string; status: string; amount_minor?: number }[] = []
  async authorize(req: AuthorizeRequest): Promise<Authorization> {
    this.calls.push(req)
    const d = this.decide(req)
    if (d === "allow")
      return {
        decision: "allow",
        policy_version: "fake-v1",
        reservation_id: `res_${this.calls.length}`,
      }
    if (d === "deny")
      return {
        decision: "deny",
        policy_version: "fake-v1",
        reasons: ["paused"],
      }
    return {
      decision: "require_approval",
      policy_version: "fake-v1",
      reasons: ["level_3"],
      approval_request_id: "apr_fake_1",
    }
  }
  async confirm(
    ref: { idempotency_key: string },
    o: { status: string; amount_minor?: number }
  ) {
    this.confirms.push({ key: ref.idempotency_key, ...o })
  }
  async isPaused() {
    return false
  }
}

/** A mock adapter that over-reports one day's spend, to prove budget drift handling. */
class OverspendingAdapter extends MockChannelAdapter {
  extra = 0
  async getSpend(ref: CampaignRef, range: DateRange): Promise<SpendReport> {
    const r = await super.getSpend(ref, range)
    if (!this.extra || !r.days.length) return r
    const days = r.days.map((d, i) =>
      i === 0 ? { ...d, amount_minor: d.amount_minor + this.extra } : d
    )
    return { ...r, days, total_minor: r.total_minor + this.extra }
  }
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let reviewer: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let A = ""
    let B = ""
    let realGovernance: any
    let adminId = ""
    const ok = { validateStatus: () => true }
    const governance = new FakeGovernance()
    const exceptions = new RecordingExceptionPort()
    let clock = new Date("2026-12-11T10:00:00.000Z")
    let scripts: Record<string, CampaignScript> = {}
    let adapters: Record<string, MockChannelAdapter> = {}
    let outbox = new MockMailOutbox()
    const validation = new Map<string, ValidationFacts>()
    const orders = new Map<string, VerifiedOrder>()
    let lookupGuaranteed = true
    let wrap: (a: MockChannelAdapter) => MockChannelAdapter = (a) => a

    const h = (store: string, who = admin) => ({
      ...ok,
      headers: { ...who.headers, "x-ac-store-id": store },
    })
    const get = (p: string, store = A, who = admin) =>
      api.get(`${BASE}${p}`, h(store, who))
    const post = (p: string, b: unknown = {}, store = A, who = admin) =>
      api.post(`${BASE}${p}`, b, h(store, who))
    let publishableA = ""
    /** SEC-0915-21: the person's confirmation link, posted by store A's storefront. */
    const confirmLink = (
      subject_key: string,
      token: unknown,
      store_id = A,
      headers: Record<string, string> = {
        "x-publishable-api-key": publishableA,
      }
    ) =>
      api.post(
        "/store/ac/marketing/consent/confirm",
        { store_id, subject_key, token },
        { ...ok, headers }
      )
    const today = () => clock.toISOString().slice(0, 10)
    const plusDays = (n: number) =>
      new Date(clock.getTime() + n * DAY_MS).toISOString().slice(0, 10)
    let seq = 0
    const k = (p: string) => `${p}-${++seq}-key`

    function bind() {
      const now = () => clock
      adapters = {
        mock_google_ads: new OverspendingAdapter("google_ads", {
          now,
          scripts,
          spend_delay_s: 3600,
        }),
        mock_meta_ads: new MockChannelAdapter("meta_ads", { now, scripts }),
        mock_email: new MockChannelAdapter("email", { now, scripts }),
      }
      container.register(GOVERNANCE_PORT_KEY, asValue(governance))
      container.register(EXCEPTION_PORT_KEY, asValue(exceptions))
      container.register(MARKETING_CLOCK_KEY, asValue({ now }))
      container.register(MARKETING_MAILER_KEY, asValue(outbox))
      container.register(
        MARKETING_ADAPTERS_KEY,
        asValue({
          get: (id: string) => (adapters[id] ? wrap(adapters[id]) : null),
          keyLookupGuaranteed: () => lookupGuaranteed,
        })
      )
      container.register(
        MARKETING_VALIDATION_FACTS_KEY,
        asValue({
          read: async (link_id: string, store_id: string) => {
            const f = validation.get(link_id)
            return f && f.store_id === store_id ? f : f ? { ...f } : null
          },
        })
      )
      container.register(
        MARKETING_PRODUCT_FACTS_KEY,
        asValue({
          read: async () => ({
            title: "Linen tote",
            material: "linen",
            origin_country: "pt",
          }),
        })
      )
      container.register(
        MARKETING_ORDER_FACTS_KEY,
        asValue({
          read: async (ids: string[]) =>
            new Map(ids.map((id) => [id, orders.get(id) ?? null])),
        })
      )
    }

    const passing = (
      link_id: string,
      store_id: string,
      over: Partial<ValidationFacts> = {}
    ): ValidationFacts => ({
      run_id: `vrun_${link_id}`,
      link_id,
      product_id: `prod_${link_id}`,
      store_id,
      effective_status: "passed_with_warnings",
      finished_at: clock.toISOString(),
      margin_pairs: [
        {
          variant_id: "var_1",
          market: "nl",
          status: "passed_with_warnings",
          calculation: {
            net_price: "2479",
            contribution: "1000",
            margin_bp: "4033",
          },
        },
      ],
      ...over,
    })

    /** Plan approved, creative approved, campaign created and walked to `scheduled`. */
    async function scheduled(
      channel = "google_ads",
      store = A,
      daily = 1000,
      days = 5
    ) {
      const link = `link_${++seq}`
      validation.set(link, passing(link, store))
      const plan = await post(
        "/plans",
        {
          link_id: link,
          market: "nl",
          objective: "sales",
          channels: [channel],
          idempotency_key: k("plan"),
        },
        store
      )
      expect(plan.status).toBe(201)
      expect(
        (await post(`/plans/${plan.data.plan.id}/approve`, {}, store, reviewer))
          .status
      ).toBe(200)
      const cr = await post(
        "/creatives",
        {
          plan_id: plan.data.plan.id,
          channel,
          locale: "nl-NL",
          headline: "Linen tote",
          body: "Made of linen.",
          claims: [{ key: "material", value: "linen" }],
        },
        store
      )
      expect(cr.data.creative.status).toBe("checked")
      expect(
        (
          await post(
            `/creatives/${cr.data.creative.id}/approve`,
            {},
            store,
            reviewer
          )
        ).status
      ).toBe(200)
      const camp = await post(
        "/campaigns",
        {
          plan_id: plan.data.plan.id,
          channel,
          name: "Winter tote",
          daily_minor: daily,
          currency: "eur",
          start_day: today(),
          end_day: plusDays(days - 1),
          creative_ids: [cr.data.creative.id],
          idempotency_key: k("camp"),
        },
        store
      )
      expect(camp.status).toBe(201)
      const id = camp.data.campaign.id
      for (const step of ["submit", "review", "approve", "schedule"]) {
        const r = await post(`/campaigns/${id}/${step}`, {}, store)
        expect([step, r.status]).toEqual([step, 200])
      }
      return {
        plan: plan.data.plan,
        creative: cr.data.creative,
        campaign: camp.data.campaign,
      }
    }

    beforeAll(async () => {
      container = getContainer()
      realGovernance = container.resolve(GOVERNANCE_PORT_KEY)
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "marketing-ops@example.test" })
      admin = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: user.id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: user.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "marketing test key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
      const [a, b] = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Marketing A" }, { name: "Marketing B" }])
      A = a.id
      B = b.id
      const { result: pks } = await createApiKeysWorkflow(container).run({
        input: {
          api_keys: [
            {
              title: "Marketing A storefront",
              type: "publishable",
              created_by: "",
            },
          ],
        },
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: pks[0].id, add: [A] },
      })
      publishableA = pks[0].token
      adminId = user.id
      const second = await container
        .resolve(Modules.USER)
        .createUsers({ email: "marketing-reviewer@example.test" })
      reviewer = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: second.id,
              actor_type: "user",
              auth_identity_id: "authid_reviewer",
              app_metadata: { user_id: second.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
    })

    beforeEach(() => {
      clock = new Date("2026-12-11T10:00:00.000Z")
      scripts = {}
      outbox = new MockMailOutbox()
      governance.decide = () => "allow"
      lookupGuaranteed = true
      wrap = (a) => a
      governance.calls = []
      governance.confirms = []
      exceptions.opened.length = 0
      bind()
    })

    describe("scope and auth", () => {
      it("needs a known store header; decision routes refuse API keys", async () => {
        expect(
          (await api.get(`${BASE}/plans`, { ...ok, ...admin })).data.code
        ).toBe("store_scope_required")
        expect((await get("/plans", "sc_unknown")).status).toBe(404)
        expect(
          (
            await api.get(`${BASE}/plans`, {
              ...ok,
              headers: { "x-ac-store-id": A },
            })
          ).status
        ).toBe(401)
        const link = "link_auth"
        validation.set(link, passing(link, A))
        const plan = await post(
          "/plans",
          {
            link_id: link,
            market: "nl",
            objective: "sales",
            channels: ["google_ads"],
            idempotency_key: k("plan"),
          },
          A,
          apiKey
        )
        expect(plan.status).toBe(201)
        expect(plan.data.plan.created_by).toMatch(/^system:api_key:/)
        const id = plan.data.plan.id
        for (const path of [
          `/plans/${id}/approve`,
          `/plans/${id}/retire`,
          `/creatives/x/approve`,
          `/creatives/x/reject`,
          `/campaigns/x/review`,
          `/campaigns/x/approve`,
          `/campaigns/x/activate`,
          `/campaigns/x/resume`,
          `/campaigns/x/budget`,
          `/campaigns/x/reconcile/resolve`,
        ]) {
          const body = path.endsWith("budget")
            ? { daily_minor: 1 }
            : path.endsWith("resolve")
              ? { state: "failed", evidence_ref: "t" }
              : {}
          const r = await post(path, body, A, apiKey)
          expect([path, r.status, r.data.code]).toEqual([
            path,
            403,
            "forbidden",
          ])
        }
        expect(governance.calls).toHaveLength(0)
      })
    })

    describe("plans", () => {
      it("exist only for validated, profitable products and show break-even CAC and ROAS", async () => {
        validation.set(
          "link_failed",
          passing("link_failed", A, { effective_status: "failed" })
        )
        validation.set(
          "link_loss",
          passing("link_loss", A, {
            margin_pairs: [
              {
                variant_id: "v",
                market: "nl",
                status: "passed",
                calculation: {
                  net_price: "1000",
                  contribution: "-5",
                  margin_bp: "-50",
                },
              },
            ],
          })
        )
        validation.set("link_ok", passing("link_ok", A))
        const body = (link_id: string, extra = {}) => ({
          link_id,
          market: "nl",
          objective: "sales",
          channels: ["google_ads"],
          idempotency_key: k("plan"),
          ...extra,
        })
        expect((await post("/plans", body("link_missing"))).data).toMatchObject(
          {
            code: "plan_not_eligible",
            message: expect.stringContaining("validation_missing"),
          }
        )
        expect(
          (await post("/plans", body("link_failed"))).data.message
        ).toContain("validation_not_passed")
        expect(
          (await post("/plans", body("link_loss"))).data.message
        ).toContain("not_profitable")
        expect(
          (await post("/plans", body("link_ok"), B)).data.message
        ).toContain("validation_other_store")
        expect(
          (await post("/plans", body("link_ok", { target_cac_minor: 1001 })))
            .data.message
        ).toContain("target_cac_above_break_even")
        const r = await post(
          "/plans",
          body("link_ok", { target_cac_minor: 900 })
        )
        expect(r.status).toBe(201)
        expect(r.data.plan).toMatchObject({
          status: "draft",
          kind: "simulation",
          validation_run_id: "vrun_link_ok",
          economics: {
            break_even_cac_minor: 1000,
            break_even_roas_bp: 24790,
            label: "estimated",
            currency: "eur",
            target_cac_minor: 900,
          },
        })
        expect((await get(`/plans/${r.data.plan.id}`, B)).status).toBe(404)
        expect(
          (await get(`/plans?status=draft`)).data.plans.some(
            (p: { id: string }) => p.id === r.data.plan.id
          )
        ).toBe(true)
      })
    })

    describe("creatives", () => {
      it("keep provenance, block invented reviews and need an admin approval", async () => {
        validation.set("link_cr", passing("link_cr", A))
        const plan = (
          await post("/plans", {
            link_id: "link_cr",
            market: "nl",
            objective: "sales",
            channels: ["meta_ads"],
            idempotency_key: k("plan"),
          })
        ).data.plan
        const bad = await post("/creatives", {
          plan_id: plan.id,
          channel: "meta_ads",
          locale: "nl-NL",
          headline: "Rated 4.9/5 by 2,000 customers",
          body: "The best tote.",
          claims: [{ key: "waterproof", value: true }],
        })
        expect(bad.status).toBe(201)
        expect(bad.data.creative).toMatchObject({
          status: "draft",
          origin: "human",
          drafted_by_type: "admin",
          source_facts: { material: "linen" },
        })
        expect(
          bad.data.creative.check.findings.map((f: { code: string }) => f.code)
        ).toEqual(
          expect.arrayContaining([
            "claim_unknown_fact",
            "review_or_rating_claim",
            "superlative_claim",
          ])
        )
        expect(
          (
            await post(
              `/creatives/${bad.data.creative.id}/approve`,
              {},
              A,
              reviewer
            )
          ).data.code
        ).toBe("claims_check_failed")
        expect(
          (await post(`/creatives/${bad.data.creative.id}/reject`)).data
            .creative.status
        ).toBe("rejected")
        const plain = await post("/creatives", {
          plan_id: plan.id,
          channel: "meta_ads",
          locale: "de-DE",
          headline: "Leinentasche",
          body: "Aus Leinen.",
          origin: "ai_suggested",
        })
        expect(plain.data.creative).toMatchObject({
          status: "checked",
          origin: "ai_suggested",
        })
        expect(
          (
            await post(
              `/creatives/${plain.data.creative.id}/approve`,
              {},
              B,
              reviewer
            )
          ).status
        ).toBe(404)
        // Four-eyes (SEC-W2-07): the author cannot approve their own creative or plan.
        expect(
          (await post(`/creatives/${plain.data.creative.id}/approve`)).data
        ).toMatchObject({ code: "self_approval_forbidden" })
        expect(
          (await post(`/creatives/${plain.data.creative.id}/approve`)).status
        ).toBe(403)
        expect((await post(`/plans/${plan.id}/approve`)).data).toMatchObject({
          code: "self_approval_forbidden",
        })
        expect(
          (
            await post(
              `/creatives/${plain.data.creative.id}/approve`,
              {},
              A,
              reviewer
            )
          ).data.creative
        ).toMatchObject({ status: "approved", decided_by: expect.any(String) })
      })
    })

    describe("activation through governance", () => {
      it("asks for approval, then activates with the approval bound, and commits the reservation", async () => {
        const { campaign } = await scheduled("google_ads", A, 1000, 5)
        governance.decide = (req) =>
          req.approval_id === "apr_fake_1" ? "allow" : "require_approval"
        const blocked = await post(`/campaigns/${campaign.id}/activate`)
        expect(blocked.status).toBe(403)
        expect(blocked.data).toMatchObject({
          code: "approval_required",
          approval_request_id: "apr_fake_1",
          campaign: { status: "scheduled", approval_request_id: "apr_fake_1" },
        })
        expect(adapters.mock_google_ads.providerCampaignCount).toBe(0)

        const r = await post(`/campaigns/${campaign.id}/activate`, {
          approval_id: "apr_fake_1",
        })
        expect(r.status).toBe(200)
        expect(r.data).toMatchObject({
          outcome: "active",
          label: "SIMULATED",
          campaign: { status: "active", kind: "simulation" },
        })
        expect(adapters.mock_google_ads.providerCampaignCount).toBe(1)
        expect(governance.calls).toHaveLength(2)
        const req = governance.calls[1]
        expect(req).toMatchObject({
          action: "campaign.activate",
          store_id: A,
          market: "nl",
          effect_mode: "simulation",
          amount_minor: 5000,
          currency: "eur",
          approval_id: "apr_fake_1",
          resource: { type: "marketing_campaign", id: campaign.id },
          idempotency_key: `camp:${campaign.id}:v1:attempt:2`,
          params: {
            purpose: "activate",
            daily_minor: 1000,
            from: today(),
            to: plusDays(4),
          },
        })
        expect(governance.calls[0].idempotency_key).toBe(
          `camp:${campaign.id}:v1:attempt:1`
        )
        // data_observed_at: when the plan's validation run finished (contract 12).
        expect(
          governance.calls.every(
            (c) => c.data_observed_at === "2026-12-11T10:00:00.000Z"
          )
        ).toBe(true)
        expect(governance.confirms).toEqual([
          { key: req.idempotency_key, status: "succeeded" },
        ])
        expect(r.data.campaign.budget_versions).toEqual([
          expect.objectContaining({
            n: 1,
            reserved_minor: 5000,
            state: "committed",
            governance_key: req.idempotency_key,
          }),
        ])
        // Repeat is harmless; another store cannot see or touch it.
        expect(
          (await post(`/campaigns/${campaign.id}/activate`)).data.outcome
        ).toBe("already_active")
        expect((await get(`/campaigns/${campaign.id}`, B)).status).toBe(404)
        expect(
          (await post(`/campaigns/${campaign.id}/pause`, {}, B)).status
        ).toBe(404)
        const history = (await get(`/campaigns/${campaign.id}`)).data
        expect(history.label).toBe("SIMULATED")
        expect(history.events.map((e: { type: string }) => e.type)).toEqual(
          expect.arrayContaining(["submission.claimed", "submission.result"])
        )
      })

      it("goes back to scheduled on deny and sends nothing", async () => {
        const { campaign } = await scheduled()
        governance.decide = () => "deny"
        const r = await post(`/campaigns/${campaign.id}/activate`)
        expect(r.status).toBe(403)
        expect(r.data).toMatchObject({
          code: "governance_denied",
          reasons: ["paused"],
          campaign: { status: "scheduled" },
        })
        expect(adapters.mock_google_ads.providerCampaignCount).toBe(0)
        expect(governance.confirms).toEqual([])
      })

      it("never resends a maybe-sent campaign; reconciliation finds it by key", async () => {
        const { campaign } = await scheduled()
        scripts[`camp:${campaign.id}:v1`] = { create: ["timeout_after_create"] }
        bind()
        const r = await post(`/campaigns/${campaign.id}/activate`)
        expect(r.data).toMatchObject({
          outcome: "reconciliation_required",
          campaign: { status: "reconciliation_required" },
        })
        expect(governance.confirms).toEqual([
          { key: `camp:${campaign.id}:v1:attempt:1`, status: "uncertain" },
        ])
        expect(
          (await post(`/campaigns/${campaign.id}/activate`)).data.code
        ).toBe("invalid_transition")
        const rec = await post(`/campaigns/${campaign.id}/reconcile`)
        expect(rec.data.campaign).toMatchObject({
          status: "active",
          external_campaign_ref: expect.stringMatching(/^mock_google_ads:/),
        })
        expect(rec.data.campaign.budget_versions[0].state).toBe("uncertain")
        expect(adapters.mock_google_ads.providerCampaignCount).toBe(1)
        expect(governance.calls).toHaveLength(1)
      })

      it("retries a not-sent create once with a new governance key", async () => {
        const { campaign } = await scheduled()
        scripts[`camp:${campaign.id}:v1`] = {
          create: ["timeout_before_send", "accept"],
        }
        bind()
        expect(
          (await post(`/campaigns/${campaign.id}/activate`)).data
        ).toMatchObject({
          outcome: "retry",
          campaign: { status: "submission_pending" },
        })
        expect(
          (await post(`/campaigns/${campaign.id}/activate`)).data.outcome
        ).toBe("active")
        expect(governance.calls.map((c) => c.idempotency_key)).toEqual([
          `camp:${campaign.id}:v1:attempt:1`,
          `camp:${campaign.id}:v1:attempt:2`,
        ])
        expect(governance.confirms.map((c) => c.status)).toEqual([
          "failed",
          "succeeded",
        ])
      })
    })

    describe("pause, resume, budget, delayed spend, drift", () => {
      it("pauses without governance, resumes and changes budget only through it", async () => {
        const { campaign } = await scheduled("google_ads", A, 1000, 10)
        await post(`/campaigns/${campaign.id}/activate`)
        governance.decide = () => "deny"
        const paused = await post(
          `/campaigns/${campaign.id}/pause`,
          {},
          A,
          apiKey
        )
        expect(paused.data.campaign.status).toBe("paused")
        expect((await post(`/campaigns/${campaign.id}/resume`)).data.code).toBe(
          "governance_denied"
        )
        governance.decide = () => "allow"
        clock = new Date(clock.getTime() + DAY_MS)
        const resumed = await post(`/campaigns/${campaign.id}/resume`)
        expect(resumed.status).toBe(200)
        expect(resumed.data.campaign.status).toBe("active")
        const resumeReq = governance.calls[governance.calls.length - 1]
        expect(resumeReq).toMatchObject({
          params: { purpose: "resume" },
          amount_minor: 9000,
          idempotency_key: `camp:${campaign.id}:v1:attempt:3`,
        })
        // A decrease: the mock provider reports past days at the current budget,
        // so an increase would show as overspend on earlier days (mock limitation).
        const budget = await post(`/campaigns/${campaign.id}/budget`, {
          daily_minor: 500,
        })
        expect(budget.data.campaign).toMatchObject({ daily_minor: 500 })
        const budgetReq = governance.calls[governance.calls.length - 1]
        expect(budgetReq).toMatchObject({
          params: { purpose: "budget_change", daily_minor: 500 },
          amount_minor: 4500,
        })
        expect(
          (
            await adapters.mock_google_ads.getStatus({
              external_campaign_ref: budget.data.campaign.external_campaign_ref,
            })
          ).budget.daily_minor
        ).toBe(500)
        expect(
          budget.data.campaign.budget_versions.map(
            (v: { n: number; state: string }) => [v.n, v.state]
          )
        ).toEqual([
          [1, "committed"],
          [2, "committed"],
          [3, "committed"],
        ])
        // No drift: provider budget equals the governed one.
        const sync = await post(`/campaigns/${campaign.id}/sync`)
        expect(sync.data.sync.findings).toEqual([])
      })

      it("confirms delayed spend only once final, and completes after the end day", async () => {
        const { campaign } = await scheduled("google_ads", A, 1000, 3)
        await post(`/campaigns/${campaign.id}/activate`)
        clock = new Date(clock.getTime() + 2 * DAY_MS)
        let s = (await post(`/campaigns/${campaign.id}/sync`)).data.sync
        expect(s).toMatchObject({ status: "active", confirmed_versions: [] })
        // After the end day but before the provider's reporting delay: completed, still pending.
        clock = new Date(Date.parse(`${plusDays(1)}T00:10:00.000Z`))
        s = (await post(`/campaigns/${campaign.id}/sync`)).data.sync
        expect(s).toMatchObject({ status: "completed", confirmed_versions: [] })
        clock = new Date(clock.getTime() + 2 * 3600 * 1000)
        s = (await post(`/campaigns/${campaign.id}/sync`)).data.sync
        expect(s.confirmed_versions).toEqual([1])
        const key = `camp:${campaign.id}:v1:attempt:1`
        expect(governance.confirms).toEqual([
          { key, status: "succeeded" },
          { key, status: "succeeded", amount_minor: 3000 },
        ])
        const read = (await get(`/campaigns/${campaign.id}`)).data.campaign
        expect(read.budget_versions[0]).toMatchObject({
          state: "confirmed",
          confirmed_minor: 3000,
        })
        expect(exceptions.opened).toEqual([])
        expect(s.conversion_days).toBeGreaterThanOrEqual(0)
      })

      it("pauses and opens budget_overrun when the provider spends more than authorised", async () => {
        const { campaign } = await scheduled("google_ads", A, 1000, 5)
        await post(`/campaigns/${campaign.id}/activate`)
        ;(adapters.mock_google_ads as OverspendingAdapter).extra = 700
        clock = new Date(clock.getTime() + 2 * DAY_MS)
        const s = (await post(`/campaigns/${campaign.id}/sync`)).data.sync
        expect(s.findings).toContain("spend_over_budget")
        expect(s.status).toBe("paused")
        expect(exceptions.opened).toEqual([
          expect.objectContaining({
            kind: "budget_overrun",
            severity: "critical",
            store_id: A,
            subject_id: campaign.id,
          }),
        ])
        const ref = (await get(`/campaigns/${campaign.id}`)).data.campaign
          .external_campaign_ref
        expect(
          (
            await adapters.mock_google_ads.getStatus({
              external_campaign_ref: ref,
            })
          ).status
        ).toBe("paused")
        // Same problem again: no second exception.
        await post(`/campaigns/${campaign.id}/sync`)
        expect(exceptions.opened).toHaveLength(1)
      })

      it("follows a provider pause as a warning", async () => {
        const { campaign } = await scheduled("meta_ads", A, 800, 5)
        scripts[`camp:${campaign.id}:v1`] = {
          drift: { after_s: 3600, to: "paused" },
        }
        bind()
        await post(`/campaigns/${campaign.id}/activate`)
        clock = new Date(clock.getTime() + 2 * 3600 * 1000)
        const s = (await post(`/campaigns/${campaign.id}/sync`)).data.sync
        expect(s).toMatchObject({
          findings: ["provider_paused"],
          status: "paused",
        })
        expect(exceptions.opened).toEqual([])
      })
    })

    describe("consent and e-mail", () => {
      it("AG-013-20: with the live-send switch on, signup and confirm rows are real (simulated=false); off, simulated", async () => {
        const rowsOf = (key: string) =>
          container
            .resolve<any>(MARKETING_OPS_MODULE)
            .consentStatuses(A, [key], "marketing_email", false)
        try {
          // Boot snapshot says live: the boot-time provider stays noop, so nothing leaves the process.
          setBootMailIsLiveForTest(true)
          const live = await post("/consent/signups", {
            address: "live-consent@example.test",
            source: "signup_form",
            evidence_ref: "form_v1",
          })
          expect(live.status).toBe(201)
          expect(live.data.simulated).toBe(false)
          const token = outbox.sent.find(
            (m) =>
              m.subject_key === live.data.subject_key &&
              m.template === "double_opt_in"
          )?.confirmation_token
          const ok1 = await confirmLink(live.data.subject_key, token)
          expect(ok1.data).toMatchObject({ status: "confirmed" })
          // A real (non-simulated) confirmed row is visible to live reads.
          expect(
            (await rowsOf(live.data.subject_key)).get(live.data.subject_key)
          ).toBe("confirmed")
          // Switch off: rows are simulated and invisible to live reads.
          setBootMailIsLiveForTest(false)
          const sim = await post("/consent/signups", {
            address: "sim-consent@example.test",
            source: "signup_form",
            evidence_ref: "form_v1",
          })
          expect(sim.data.simulated).toBe(true)
          const token2 = outbox.sent.find(
            (m) =>
              m.subject_key === sim.data.subject_key &&
              m.template === "double_opt_in"
          )?.confirmation_token
          expect(
            (await confirmLink(sim.data.subject_key, token2)).data
          ).toMatchObject({ status: "confirmed" })
          expect(
            (await rowsOf(sim.data.subject_key)).has(sim.data.subject_key)
          ).toBe(false)
        } finally {
          setBootMailIsLiveForTest(false)
        }
      })
      it("double opt-in, suppression and unsubscribe are checked before a mock send", async () => {
        const order = await post("/consent/signups", {
          address: "buyer@example.test",
          source: "order",
          evidence_ref: "checkout_v1",
        })
        expect(order.data.code).toBe("order_is_not_consent")
        const s1 = await post("/consent/signups", {
          address: "one@example.test",
          source: "signup_form",
          evidence_ref: "form_v1",
        })
        expect(s1.status).toBe(201)
        expect(s1.data).toMatchObject({
          status: "pending",
          simulated: true,
          subject_key: subjectKey(A, "one@example.test"),
        })
        expect(JSON.stringify(s1.data)).not.toContain("one@example.test")
        // SEC-W2-02: the token travels only in the (mock) mail, never back to the caller.
        expect(Object.keys(s1.data).sort()).toEqual([
          "simulated",
          "status",
          "subject_key",
        ])
        const tokenOf = (subject_key: string) =>
          outbox.sent.find(
            (m) =>
              m.subject_key === subject_key && m.template === "double_opt_in"
          )?.confirmation_token
        expect(tokenOf(s1.data.subject_key)).toEqual(expect.any(String))
        // The person confirms through the storefront link; failures say nothing about the state.
        expect(
          (await confirmLink(s1.data.subject_key, "x".repeat(32))).data.code
        ).toBe("confirmation_failed")
        expect(
          (
            await confirmLink(
              s1.data.subject_key,
              tokenOf(s1.data.subject_key),
              B
            )
          ).data.code
        ).toBe("confirmation_failed")
        expect(
          (await confirmLink(s1.data.subject_key, tokenOf(s1.data.subject_key)))
            .data
        ).toEqual({ status: "confirmed" })
        const s2 = await post("/consent/signups", {
          address: "two@example.test",
          source: "signup_form",
          evidence_ref: "form_v1",
        })
        const s3 = await post("/consent/signups", {
          address: "three@example.test",
          source: "signup_form",
          evidence_ref: "form_v1",
        })
        await confirmLink(s3.data.subject_key, tokenOf(s3.data.subject_key))
        expect(
          (
            await post("/suppressions", {
              address: "three@example.test",
              reason: "hard_bounce",
            })
          ).data
        ).toMatchObject({ created: true })
        const nobody = subjectKey(A, "nobody@example.test")

        const { campaign } = await scheduled("email", A, 0, 3)
        const aud = await post(`/campaigns/${campaign.id}/audience`, {
          subject_keys: [
            s1.data.subject_key,
            s2.data.subject_key,
            s3.data.subject_key,
            nobody,
          ],
        })
        expect(aud.data.audience).toMatchObject({
          requested: 4,
          eligible_count: 1,
          excluded: {
            suppressed: 1,
            no_consent: 1,
            consent_pending: 1,
            consent_withdrawn: 0,
          },
        })
        expect(aud.data.audience.eligible).toBeUndefined()

        const r = await post(`/campaigns/${campaign.id}/activate`)
        expect(r.data).toMatchObject({ outcome: "active", mock_sends: 1 })
        expect(governance.calls[0]).toMatchObject({
          action: "campaign.activate",
          amount_minor: 0,
          effect_mode: "simulation",
        })
        const sends = outbox.sent.filter((m) => m.template === "campaign")
        expect(sends).toEqual([
          {
            store_id: A,
            subject_key: s1.data.subject_key,
            template: "campaign",
            campaign_id: campaign.id,
            kind: "mock",
          },
        ])
        expect(JSON.stringify(outbox.sent)).not.toContain("@")
        // Every consent row made under mock mail is marked simulated (SEC-W2-02).
        const rows = await container
          .resolve<any>(MARKETING_OPS_MODULE)
          .consentStatuses(A, [s1.data.subject_key], "marketing_email")
        expect(rows.has(s1.data.subject_key)).toBe(false)

        // After an unsubscribe, a second campaign to the same person has nobody to send to.
        expect(
          (
            await post(
              "/consent/unsubscribe",
              { subject_key: s1.data.subject_key, source: "unsubscribe_link" },
              A,
              apiKey
            )
          ).data
        ).toMatchObject({ suppressed: true, status: "withdrawn" })
        const second = await scheduled("email", A, 0, 3)
        await post(`/campaigns/${second.campaign.id}/audience`, {
          subject_keys: [s1.data.subject_key],
        })
        expect(
          (await post(`/campaigns/${second.campaign.id}/activate`)).data.code
        ).toBe("no_eligible_recipients")
        const status = await post("/consent/status", {
          subject_keys: [s1.data.subject_key, s2.data.subject_key],
        })
        expect(status.data.simulated).toBe(true)
        expect(status.data.subjects).toEqual(
          expect.arrayContaining([
            {
              subject_key: s1.data.subject_key,
              consent: "withdrawn",
              suppressed: true,
            },
            {
              subject_key: s2.data.subject_key,
              consent: "pending",
              suppressed: false,
            },
          ])
        )
        expect(
          (
            await post(
              "/consent/status",
              { subject_keys: [s1.data.subject_key] },
              B
            )
          ).data.subjects[0]
        ).toEqual({
          subject_key: s1.data.subject_key,
          consent: null,
          suppressed: false,
        })
      })
    })

    describe("edges and recovery", () => {
      it("refuses steps out of order and windows that have passed", async () => {
        const { campaign } = await scheduled()
        expect((await post(`/campaigns/${campaign.id}/submit`)).data.code).toBe(
          "invalid_transition"
        )
        expect(
          (await post(`/campaigns/${campaign.id}/reconcile`)).data.code
        ).toBe("invalid_transition")
        expect((await post(`/campaigns/${campaign.id}/pause`)).data.code).toBe(
          "invalid_transition"
        )
        expect((await post(`/campaigns/${campaign.id}/resume`)).data.code).toBe(
          "invalid_transition"
        )
        expect(
          (await post(`/campaigns/${campaign.id}/budget`, { daily_minor: 10 }))
            .data.code
        ).toBe("invalid_transition")
        expect(
          (
            await post(`/campaigns/${campaign.id}/audience`, {
              subject_keys: [subjectKey(A, "x@example.test")],
            })
          ).data.code
        ).toBe("not_email")
        clock = new Date(clock.getTime() + 30 * DAY_MS)
        expect(
          (await post(`/campaigns/${campaign.id}/activate`)).data.code
        ).toBe("campaign_window_passed")
        const sync = await post(`/campaigns/${campaign.id}/sync`)
        expect(sync.data.sync).toMatchObject({
          status: "scheduled",
          findings: [],
        })
        const list = await get(
          `/campaigns?status=scheduled&plan_id=${campaign.plan_id}`
        )
        expect(list.data.campaigns.map((c: { id: string }) => c.id)).toEqual([
          campaign.id,
        ])
        expect((await get("/campaigns?status=nonsense")).status).toBe(400)
        expect(
          (await post(`/campaigns/${campaign.id}/cancel`)).data.campaign.status
        ).toBe("cancelled")
        expect((await post(`/campaigns/${campaign.id}/cancel`)).data.code).toBe(
          "invalid_transition"
        )
      })

      it("cancelling an active campaign stops spend at the provider first", async () => {
        const { campaign } = await scheduled()
        const active = (await post(`/campaigns/${campaign.id}/activate`)).data
          .campaign
        const cancelled = await post(
          `/campaigns/${campaign.id}/cancel`,
          {},
          A,
          apiKey
        )
        expect(cancelled.data.campaign.status).toBe("cancelled")
        expect(
          (
            await adapters.mock_google_ads.getStatus({
              external_campaign_ref: active.external_campaign_ref,
            })
          ).status
        ).toBe("paused")
        expect(
          (await post(`/plans/${campaign.plan_id}/retire`)).data.plan.status
        ).toBe("retired")
      })

      it("an admin settles an undecidable reconciliation with evidence", async () => {
        const { campaign } = await scheduled()
        scripts[`camp:${campaign.id}:v1`] = { create: ["invalid_response"] }
        bind()
        expect(
          (await post(`/campaigns/${campaign.id}/activate`)).data.outcome
        ).toBe("reconciliation_required")
        expect(
          (
            await post(`/campaigns/${campaign.id}/reconcile/resolve`, {
              state: "failed",
              evidence_ref: "ticket-1",
            })
          ).data.code
        ).toBe("reconciliation_not_undecided")
        wrap = (a) =>
          Object.assign(Object.create(a), {
            findCampaign: async () => {
              throw new Error("provider down")
            },
          })
        const undecided = await post(`/campaigns/${campaign.id}/reconcile`)
        expect(undecided.data.campaign).toMatchObject({
          status: "reconciliation_required",
          last_reconcile: { reason: "lookup_failed" },
        })
        expect(
          (
            await post(`/campaigns/${campaign.id}/reconcile/resolve`, {
              state: "active",
              evidence_ref: "ticket-1",
            })
          ).data.code
        ).toBe("external_ref_required")
        const done = await post(`/campaigns/${campaign.id}/reconcile/resolve`, {
          state: "failed",
          evidence_ref: "console-export-1",
        })
        expect(done.data.campaign.status).toBe("failed")
        expect(
          done.data.campaign.budget_versions[0].to <
            done.data.campaign.budget_versions[0].from
        ).toBe(true)
        const events = (await get(`/campaigns/${campaign.id}`)).data.events.map(
          (e: { type: string }) => e.type
        )
        expect(events).toEqual(
          expect.arrayContaining(["reconcile.undecided", "reconcile.admin"])
        )
      })

      it("a provider that keeps no key lookup leaves a missing campaign for a human", async () => {
        const { campaign } = await scheduled()
        scripts[`camp:${campaign.id}:v1`] = { create: ["timeout_after_create"] }
        bind()
        await post(`/campaigns/${campaign.id}/activate`)
        lookupGuaranteed = false
        wrap = (a) =>
          Object.assign(Object.create(a), { findCampaign: async () => null })
        const r = await post(`/campaigns/${campaign.id}/reconcile`)
        expect(r.data.campaign.last_reconcile).toEqual({
          state: "reconciliation_required",
          reason: "lookup_unsupported",
        })
      })

      it("treats an unexpected adapter error as maybe sent, and a stale claim as uncertain", async () => {
        const one = await scheduled()
        wrap = (a) =>
          Object.assign(Object.create(a), {
            createCampaign: async () => {
              throw new Error("socket closed")
            },
          })
        expect(
          (await post(`/campaigns/${one.campaign.id}/activate`)).data.outcome
        ).toBe("reconciliation_required")
        wrap = (a) => a
        const two = await scheduled()
        const original = governance.authorize.bind(governance)
        governance.authorize = async () => {
          throw new Error("crash after the claim")
        }
        expect(
          (await post(`/campaigns/${two.campaign.id}/activate`)).status
        ).toBe(500)
        governance.authorize = original
        expect(
          (await post(`/campaigns/${two.campaign.id}/activate`)).data.code
        ).toBe("submission_in_flight")
        clock = new Date(clock.getTime() + 11 * 60 * 1000)
        const r = await post(`/campaigns/${two.campaign.id}/activate`)
        expect(r.data).toMatchObject({
          outcome: "reconciliation_required",
          campaign: { status: "reconciliation_required" },
        })
      })

      it("fails after too many governance blocks and opens governance_denied", async () => {
        const { campaign } = await scheduled()
        governance.decide = () => "deny"
        let last
        for (let i = 0; i < 10; i++)
          last = await post(`/campaigns/${campaign.id}/activate`)
        expect(last!.data.outcome).toBe("failed")
        expect(
          (await get(`/campaigns/${campaign.id}`)).data.campaign.status
        ).toBe("failed")
        expect(exceptions.opened.map((e) => e.kind)).toEqual([
          "governance_denied",
        ])
        expect(
          (await post(`/campaigns/${campaign.id}/activate`)).data.code
        ).toBe("invalid_transition")
      })

      it("a failed budget change releases its reservation and keeps the old budget", async () => {
        const { campaign } = await scheduled("google_ads", A, 1000, 5)
        await post(`/campaigns/${campaign.id}/activate`)
        wrap = (a) =>
          Object.assign(Object.create(a), {
            updateBudget: async () => {
              throw new ChannelError("provider_rejected", "rejected", false)
            },
          })
        const r = await post(`/campaigns/${campaign.id}/budget`, {
          daily_minor: 800,
        })
        expect(r.data.code).toBe("provider_failed")
        expect(
          governance.confirms[governance.confirms.length - 1]
        ).toMatchObject({ status: "failed" })
        expect(
          (await get(`/campaigns/${campaign.id}`)).data.campaign.daily_minor
        ).toBe(1000)
        governance.decide = () => "require_approval"
        wrap = (a) => a
        expect(
          (await post(`/campaigns/${campaign.id}/budget`, { daily_minor: 800 }))
            .data
        ).toMatchObject({
          code: "approval_required",
          approval_request_id: "apr_fake_1",
        })
      })

      it("stops critical provider drift, survives provider read failures, and flags spend above the reservation", async () => {
        const { campaign } = await scheduled("google_ads", A, 1000, 1)
        scripts[`camp:${campaign.id}:v1`] = {
          drift: { after_s: 7200, to: "active" },
        }
        bind()
        await post(`/campaigns/${campaign.id}/activate`)
        await post(`/campaigns/${campaign.id}/pause`)
        clock = new Date(clock.getTime() + 3 * 3600 * 1000)
        let s = (await post(`/campaigns/${campaign.id}/sync`)).data.sync
        expect(s.findings).toContain("provider_running_while_paused")
        expect(exceptions.opened.map((e) => e.reason_code)).toContain(
          "provider_running_while_paused"
        )
        wrap = (a) =>
          Object.assign(Object.create(a), {
            getStatus: async () => {
              throw new Error("down")
            },
            getSpend: async () => {
              throw new Error("down")
            },
          })
        s = (await post(`/campaigns/${campaign.id}/sync`)).data.sync
        expect(s.confirmed_versions).toEqual([])
        wrap = (a) => a
        ;(adapters.mock_google_ads as OverspendingAdapter).extra = 2500
        clock = new Date(clock.getTime() + 2 * DAY_MS)
        s = (await post(`/campaigns/${campaign.id}/sync`)).data.sync
        expect(s.confirmed_versions).toEqual([1])
        expect(exceptions.opened.map((e) => e.reason_code)).toContain(
          "version_1_over_reservation"
        )
        const events = (await get(`/campaigns/${campaign.id}`)).data.events.map(
          (e: { type: string }) => e.type
        )
        expect(events).toEqual(
          expect.arrayContaining([
            "sync.status_failed",
            "sync.spend_failed",
            "spend.confirmed",
          ])
        )
      })

      it("the hourly job sweeps every store, settles spend and records provider conversions per final day", async () => {
        const a = await scheduled("google_ads", A, 1000, 2)
        const b = await scheduled("meta_ads", B, 500, 2)
        scripts[`camp:${a.campaign.id}:v1`] = {
          conversions_per_day: 3,
          value_per_conversion_minor: 2000,
        }
        bind()
        await post(`/campaigns/${a.campaign.id}/activate`)
        await post(`/campaigns/${b.campaign.id}/activate`, {}, B)
        clock = new Date(clock.getTime() + 5 * DAY_MS)
        await marketingOpsSync(container)
        const ra = (await get(`/campaigns/${a.campaign.id}`)).data.campaign
        const rb = (await get(`/campaigns/${b.campaign.id}`, B)).data.campaign
        expect([
          ra.status,
          ra.budget_versions[0].state,
          ra.budget_versions[0].confirmed_minor,
        ]).toEqual(["completed", "confirmed", 2000])
        expect([
          rb.status,
          rb.budget_versions[0].state,
          rb.budget_versions[0].confirmed_minor,
        ]).toEqual(["completed", "confirmed", 1000])
        const attribution = (await get(`/attribution?plan_id=${a.plan.id}`))
          .data.attribution
        expect(attribution.campaigns[0]).toMatchObject({
          provider_reported: {
            conversions: 6,
            value_minor: 12000,
            label: "simulated",
          },
          verified: { orders: 0 },
          spend: { amount_minor: 2000, label: "simulated" },
          verified_roas_bp: 0,
        })
        // B137-08 (IR-W2-139): unfiltered attribution stays per store; store
        // A's provider-reported conversions never show under store B.
        const allA = (await get("/attribution")).data.attribution
        const allB = (await get("/attribution", B)).data.attribution
        const campaignIds = (x: any) =>
          x.campaigns.map((c: any) => c.campaign_id)
        expect(campaignIds(allA)).toContain(a.campaign.id)
        expect(campaignIds(allA)).not.toContain(b.campaign.id)
        expect(campaignIds(allB)).toContain(b.campaign.id)
        expect(campaignIds(allB)).not.toContain(a.campaign.id)
        expect(JSON.stringify(allB)).not.toContain(a.plan.id)
        expect(
          allB.campaigns.every(
            (c: any) => c.provider_reported.value_minor !== 12000
          )
        ).toBe(true)
        const rec = (await post(`/plans/${a.plan.id}/recommendations`)).data
        expect(rec.recommendations[0].codes).toEqual([
          "insufficient_data",
          "review_attribution_gap",
        ])
        const exp = await post(`/plans/${a.plan.id}/experiments`, {
          hypothesis_code: "material_headline",
          metric: "verified_net_sales",
          arms: [
            { creative_id: a.creative.id, split_bp: 5000 },
            { creative_id: a.creative.id, split_bp: 5000 },
          ],
          max_days: 14,
        })
        expect(exp.data.code).toBe("invalid_experiment")
        // A second sweep changes nothing.
        const confirms = governance.confirms.length
        await marketingOpsSync(container)
        expect(governance.confirms.length).toBe(confirms)
      })

      it("uses Medusa products and orders when no facts source is bound", async () => {
        const one = await scheduled()
        container.register(MARKETING_PRODUCT_FACTS_KEY, asValue(null))
        container.register(MARKETING_ORDER_FACTS_KEY, asValue(null))
        const [product] = await container
          .resolve(Modules.PRODUCT)
          .createProducts([
            {
              title: "Real tote",
              material: "cotton",
              origin_country: "PT",
              weight: 300,
            },
          ])
        validation.set(
          "link_real",
          passing("link_real", A, { product_id: product.id })
        )
        const plan = (
          await post("/plans", {
            link_id: "link_real",
            market: "nl",
            objective: "sales",
            channels: ["google_ads"],
            idempotency_key: k("plan"),
          })
        ).data.plan
        const cr = await post("/creatives", {
          plan_id: plan.id,
          channel: "google_ads",
          locale: "nl-NL",
          headline: "Real tote",
          body: "Cotton.",
          claims: [
            { key: "material", value: "cotton" },
            { key: "weight_g", value: 300 },
          ],
        })
        expect(cr.data.creative).toMatchObject({
          status: "checked",
          source_facts: {
            title: "Real tote",
            material: "cotton",
            origin_country: "pt",
            weight_g: 300,
          },
        })
        await post(`/campaigns/${one.campaign.id}/activate`)
        await post(`/campaigns/${one.campaign.id}/claims`, {
          order_id: "order_not_in_medusa",
          value_minor: 100,
        })
        const at = (await get(`/attribution?plan_id=${one.plan.id}`)).data
          .attribution
        expect(at.orders).toMatchObject({
          claimed: 1,
          verified_paid: 0,
          unverified: { not_found: 1 },
        })
      })

      it("rejects bad addresses without echoing them and accepts unsubscribe by address", async () => {
        const bad = await post("/consent/unsubscribe", {
          address: "not-an-address",
          source: "unsubscribe_link",
        })
        expect(bad.data.code).toBe("invalid_address")
        expect(JSON.stringify(bad.data)).not.toContain("not-an-address")
        expect(
          (
            await post("/suppressions", {
              address: "not-an-address",
              reason: "admin",
            })
          ).data.code
        ).toBe("invalid_address")
        expect(
          (
            await post("/consent/signups", {
              address: "nope",
              source: "signup_form",
              evidence_ref: "f",
            })
          ).data.code
        ).toBe("invalid_address")
        expect(
          (
            await post("/consent/signups", {
              address: "a@b.test",
              source: "unsubscribe_link",
              evidence_ref: "f",
            })
          ).data.code
        ).toBe("invalid_source")
        const r = await post("/consent/unsubscribe", {
          address: "Someone@Example.test",
          source: "admin_withdrawal",
        })
        expect(r.data).toMatchObject({
          subject_key: subjectKey(A, "someone@example.test"),
          suppressed: true,
          status: "withdrawn",
        })
        expect(
          (
            await post("/suppressions", {
              subject_key: r.data.subject_key,
              reason: "complaint",
            })
          ).data.created
        ).toBe(false)
        expect(
          (await post("/consent/unsubscribe", { source: "admin_withdrawal" }))
            .status
        ).toBe(400)
      })
    })
    describe("review fixes", () => {
      it("SEC-0915-21: no admin or secret API key can mint a confirmed double opt-in", async () => {
        // PoC: admin signup, token from the (mock) mail, then confirm without the person.
        const s = await post("/consent/signups", {
          address: "poc21@example.test",
          source: "signup_form",
          evidence_ref: "form_v1",
        })
        expect(s.status).toBe(201)
        const token = outbox.sent.find(
          (m) =>
            m.subject_key === s.data.subject_key &&
            m.template === "double_opt_in"
        )?.confirmation_token
        expect(token).toEqual(expect.any(String))
        for (const who of [admin, apiKey]) {
          const r = await post(
            "/consent/confirm",
            { subject_key: s.data.subject_key, token },
            A,
            who
          )
          expect(r.status).toBeGreaterThanOrEqual(400)
          expect(r.data?.status).not.toBe("confirmed")
        }
        // A secret API key on the storefront route (no publishable key) is refused too.
        const viaKey = await confirmLink(
          s.data.subject_key,
          token,
          A,
          apiKey.headers
        )
        expect(viaKey.status).toBeGreaterThanOrEqual(400)
        const before = await post("/consent/status", {
          subject_keys: [s.data.subject_key],
        })
        expect(before.data.subjects[0].consent).toBe("pending")
        // Only the person's link confirms, once.
        expect((await confirmLink(s.data.subject_key, token)).data).toEqual({
          status: "confirmed",
        })
        expect((await confirmLink(s.data.subject_key, token)).data.code).toBe(
          "confirmation_failed"
        )
        const after = await post("/consent/status", {
          subject_keys: [s.data.subject_key],
        })
        expect(after.data.subjects[0].consent).toBe("confirmed")
      })

      it("signup needs a signed-in admin; a missing hash key answers 503", async () => {
        expect(
          (
            await post(
              "/consent/signups",
              {
                address: "k@example.test",
                source: "signup_form",
                evidence_ref: "form_v1",
              },
              A,
              apiKey
            )
          ).status
        ).toBe(403)
        const saved = {
          env: process.env.AC_ENVIRONMENT,
          key: process.env.MARKETING_CONSENT_HASH_KEY,
        }
        process.env.AC_ENVIRONMENT = "production"
        delete process.env.MARKETING_CONSENT_HASH_KEY
        try {
          const r = await post("/consent/signups", {
            address: "k@example.test",
            source: "signup_form",
            evidence_ref: "form_v1",
          })
          expect([r.status, r.data.code]).toEqual([503, "hash_key_missing"])
          expect(
            (
              await post("/consent/unsubscribe", {
                address: "k@example.test",
                source: "admin_withdrawal",
              })
            ).status
          ).toBe(503)
          expect(
            (
              await post("/suppressions", {
                address: "k@example.test",
                reason: "admin",
              })
            ).status
          ).toBe(503)
          // A configured key works in production.
          process.env.MARKETING_CONSENT_HASH_KEY = "p".repeat(32)
          const ok = await post("/consent/signups", {
            address: "k@example.test",
            source: "signup_form",
            evidence_ref: "form_v1",
          })
          expect(ok.status).toBe(201)
          expect(ok.data.subject_key).toBe(
            hmacKey(A, "k@example.test", "p".repeat(32))
          )
        } finally {
          if (saved.env === undefined) delete process.env.AC_ENVIRONMENT
          else process.env.AC_ENVIRONMENT = saved.env
          if (saved.key === undefined)
            delete process.env.MARKETING_CONSENT_HASH_KEY
          else process.env.MARKETING_CONSENT_HASH_KEY = saved.key
        }
      })

      it("answers 400, not 500, for a claim value above the column range", async () => {
        const { campaign } = await scheduled("google_ads", A, 1000, 3)
        const r = await post(`/campaigns/${campaign.id}/claims`, {
          order_id: "order_big",
          value_minor: 2_147_483_648,
        })
        expect(r.status).toBe(400)
        expect(
          (
            await post(`/campaigns/${campaign.id}/claims`, {
              order_id: "order_big",
              value_minor: 2_147_483_647,
            })
          ).status
        ).toBeLessThan(300)
      })
    })

    describe("with the real governance module", () => {
      it("needs an approval bound to the exact request and reserves the simulation advertising budget", async () => {
        const { campaign } = await scheduled("google_ads", A, 1000, 5)
        container.register(GOVERNANCE_PORT_KEY, asValue(realGovernance))
        const actor = { type: "admin", id: adminId }
        await realGovernance.setBudgetLimit(
          {
            category: "advertising",
            mode: "simulation",
            store_id: null,
            period: "total",
            period_start: "2026-01-01T00:00:00.000Z",
            currency: "eur",
            limit_minor: 1_000_000,
          },
          actor
        )
        const first = await post(`/campaigns/${campaign.id}/activate`)
        expect(first.status).toBe(403)
        expect(first.data.code).toBe("approval_required")
        const approval_id = first.data.approval_request_id
        expect(approval_id).toEqual(expect.any(String))
        expect(adapters.mock_google_ads.providerCampaignCount).toBe(0)
        await realGovernance.decideActionApproval(
          approval_id,
          { decision: "approved", reason_code: "evidence_reviewed" },
          { type: "admin", id: `${adminId}_reviewer` },
          { store_id: A }
        ) // a second admin decides: self-approval is refused since AG-011-01b
        const r = await post(`/campaigns/${campaign.id}/activate`, {
          approval_id,
        })
        expect(r.data).toMatchObject({
          outcome: "active",
          campaign: { status: "active" },
        })
        const key = `camp:${campaign.id}:v1:attempt:2`
        const reservations = await realGovernance.listReservations({
          idempotency_key: key,
        })
        expect(reservations).toEqual([
          expect.objectContaining({ state: "committed", amount_minor: 5000 }),
        ])
        // The approval was consumed: a different budget needs a new one.
        const budget = await post(`/campaigns/${campaign.id}/budget`, {
          daily_minor: 500,
          approval_id,
        })
        expect(budget.status).toBe(403)
      })
    })
    describe("governance pauses with the real governance module (AG-015-09)", () => {
      const actor = () => ({ type: "admin", id: adminId })

      it("an advertising pause denies activation and nothing reaches the channel; lifted, the request goes on to approval", async () => {
        const { campaign } = await scheduled("google_ads", A, 1000, 5)
        container.register(GOVERNANCE_PORT_KEY, asValue(realGovernance))
        await realGovernance.setPause(
          { scope: "advertising", reason: "incident" },
          actor()
        )
        try {
          const r = await post(`/campaigns/${campaign.id}/activate`)
          expect(r.status).toBe(403)
          expect(r.data).toMatchObject({
            code: "governance_denied",
            reasons: ["paused"],
            campaign: { status: "scheduled" },
          })
          expect(adapters.mock_google_ads.providerCampaignCount).toBe(0)
          // A pause for another store does not stop this one.
          await realGovernance.liftPause(
            { scope: "advertising", reason: "resolved" },
            actor()
          )
          await realGovernance.setPause(
            { scope: "store", target: B, reason: "incident" },
            actor()
          )
          const next = await post(`/campaigns/${campaign.id}/activate`)
          expect(next.status).toBe(403)
          expect(next.data.code).toBe("approval_required")
          expect(adapters.mock_google_ads.providerCampaignCount).toBe(0)
        } finally {
          await realGovernance.liftPause(
            { scope: "store", target: B, reason: "cleanup" },
            actor()
          )
        }
      })

      it("a customer_messages pause refuses the double opt-in signup before anything is written or mailed", async () => {
        container.register(GOVERNANCE_PORT_KEY, asValue(realGovernance))
        const signup = () =>
          post("/consent/signups", {
            address: "paused@example.test",
            source: "signup_form",
            evidence_ref: "form_v1",
          })
        await realGovernance.setPause(
          { scope: "customer_messages", reason: "incident" },
          actor()
        )
        try {
          const r = await signup()
          expect([r.status, r.data.code]).toEqual([409, "paused"])
          expect(outbox.sent).toHaveLength(0)
          // Other domains' pauses do not stop it.
          await realGovernance.liftPause(
            { scope: "customer_messages", reason: "resolved" },
            actor()
          )
          await realGovernance.setPause(
            { scope: "advertising", reason: "incident" },
            actor()
          )
          const ok = await signup()
          expect(ok.status).toBe(201)
          expect(ok.data.status).toBe("pending")
          expect(outbox.sent).toHaveLength(1)
          expect(outbox.sent[0]).toMatchObject({ template: "double_opt_in" })
        } finally {
          await realGovernance.liftPause(
            { scope: "advertising", reason: "cleanup" },
            actor()
          )
        }
      })
    })
    describe("attribution, recommendations, experiments", () => {
      it("keeps provider claims apart from verified paid orders, dedupes by order, never causal", async () => {
        const one = await scheduled("google_ads", A, 1000, 3)
        await post(`/campaigns/${one.campaign.id}/activate`)
        orders.set("order_paid_1", {
          order_id: "order_paid_1",
          store_id: A,
          paid_verified: true,
          net_sales_minor: 2479,
          currency: "eur",
        })
        orders.set("order_unpaid", {
          order_id: "order_unpaid",
          store_id: A,
          paid_verified: false,
          net_sales_minor: 2479,
          currency: "eur",
        })
        orders.set("order_b", {
          order_id: "order_b",
          store_id: B,
          paid_verified: true,
          net_sales_minor: 2479,
          currency: "eur",
        })
        for (const order_id of [
          "order_paid_1",
          "order_paid_1",
          "order_unpaid",
          "order_b",
          "order_ghost",
        ]) {
          await post(`/campaigns/${one.campaign.id}/claims`, {
            order_id,
            value_minor: 2479,
          })
        }
        const r = await get(`/attribution?plan_id=${one.plan.id}`)
        expect(r.status).toBe(200)
        expect(r.data.attribution).toMatchObject({
          causal: false,
          orders: {
            claimed: 4,
            verified_paid: 1,
            contested: 0,
            unverified: {
              not_found: 1,
              not_paid: 1,
              other_store: 1,
              currency_mismatch: 0,
            },
          },
          campaigns: [
            expect.objectContaining({
              campaign_id: one.campaign.id,
              verified: { orders: 1, net_sales_minor: 2479, label: "actual" },
              provider_reported: expect.objectContaining({
                source: "provider_reported",
              }),
              verified_roas_reason: "spend_pending",
            }),
          ],
        })
        expect(
          (await get(`/attribution?plan_id=${one.plan.id}`, B)).data.attribution
            .campaigns
        ).toEqual([])

        const rec = await get(`/plans/${one.plan.id}/recommendations`)
        expect(rec.data.recommendations[0]).toMatchObject({
          status: "proposal",
          executes: false,
          codes: ["insufficient_data"],
        })
        expect(
          (await post(`/plans/${one.plan.id}/recommendations`)).status
        ).toBe(201)
        const exp = await post(`/plans/${one.plan.id}/experiments`, {
          hypothesis_code: "material_headline",
          metric: "verified_paid_orders",
          arms: [
            { creative_id: one.creative.id, split_bp: 5000 },
            { creative_id: "mcre_missing", split_bp: 5000 },
          ],
          max_days: 14,
        })
        expect(exp.data.code).toBe("creative_not_approved")
        const plan = (await get(`/plans/${one.plan.id}`)).data
        expect(plan.proposals.map((p: { type: string }) => p.type)).toEqual([
          "recommendation",
        ])
      })
    })
  },
})
