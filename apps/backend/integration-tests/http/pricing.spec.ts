import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo } from "../../src/scripts/seed-demo"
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
import { SUPPLIER_OFFER_MODULE } from "../../src/modules/supplier-offer"
import {
  STORE_LAUNCH_MODULE,
  storeSetup,
} from "../../src/modules/store-launch/setup"
import {
  MedusaStorePrices,
  STORE_PRICE_GATEWAY_KEY,
} from "../../src/workflows/pricing/store-prices"
import { COMPETITOR_SOURCE_KEY } from "../../src/workflows/pricing/competitors"

/**
 * Pricing admin API (commerce-operations.md 7.3, brief AG-012-02): the real
 * module, routes, workflows, store_launch price writes and Medusa pricing,
 * with a fake governance port and a recording exception port bound in the
 * app container (proving the bound ports are the ones used). The real
 * governance module is checked once: it denies `price.apply` (level 0, live
 * outside production). Synthetic data only; nothing reaches a customer.
 */

applyTestEnv()
process.env.PRICING_ADMIN_RATE_LIMIT = "10000"
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/pricing"
const PRICE = 2500
const NOW_ISO = () => new Date().toISOString()

class FakeGovernance implements GovernancePort {
  decision: Authorization["decision"] = "allow"
  calls: AuthorizeRequest[] = []
  confirms: { key: string; status: string }[] = []
  async authorize(req: AuthorizeRequest): Promise<Authorization> {
    this.calls.push(req)
    if (this.decision === "allow")
      return { decision: "allow", policy_version: "fake-v1" }
    if (this.decision === "deny")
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
  async confirm(ref: { idempotency_key: string }, o: { status: string }) {
    this.confirms.push({ key: ref.idempotency_key, status: o.status })
  }
  async isPaused() {
    return false
  }
}

/** Server-side cost configuration of a store (SEC-W2-01), synthetic. */
const costProfile = (store_id: string) => ({
  store_id,
  rule_set: {
    version: "rules-http-1",
    min_contribution_margin_bp: 2000,
    max_change_bp: 2000,
    min_hours_between_changes: 0,
    rounding: "none",
  },
  components: {
    supplier_shipping: { amount_minor: 300, class: "known" },
    packaging: { amount_minor: 0, class: "known" },
    return_allowance: { amount_minor: 0, class: "estimated" },
    refund_allowance: { amount_minor: 0, class: "estimated" },
    chargeback_allowance: { amount_minor: 0, class: "estimated" },
    advertising_allocation: { amount_minor: 0, class: "allocated" },
    other: { amount_minor: 0, class: "estimated" },
  },
  fee_schedule: { fee_bp: 150, fee_fixed_minor: 25, class: "known" },
})

const EXPERIMENT_DESIGN = {
  hypothesis: "A slightly higher price keeps conversion and lifts margin.",
  target_population: "all_visitors",
  period: {
    starts_at: "2027-01-10T00:00:00Z",
    ends_at: "2027-02-10T00:00:00Z",
  },
  guardrails: { min_margin_bp: 2000, max_arm_deviation_bp: 1000 },
  min_evidence: { min_orders_per_arm: 100, min_days: 14 },
  stopping_conditions: ["margin_below_guardrail", "period_end"],
  outcome_analysis: "two_proportion_z",
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let ghost: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let storeA: string
    let storeB: string
    let variant: string
    let realGovernance: unknown
    const ok = { validateStatus: () => true }
    const governance = new FakeGovernance()
    const exceptions = new RecordingExceptionPort()

    const get = (p: string, h = admin) =>
      api.get(`${BASE}${p}`, { ...ok, ...h })
    const post = (p: string, b: unknown, h = admin) =>
      api.post(`${BASE}${p}`, b, { ...ok, ...h })
    const livePrice = () =>
      new MedusaStorePrices(container).read(storeA, variant, null)
    const setPrice = (amount: number, store_id = storeA) =>
      storeSetup(container).setStorePrices(store_id, [
        { variant_id: variant, amount, currency: "eur" },
      ])
    let offerId: string
    let seedHandles: string[] = []
    /** The variant's supplier offer (synthetic, simulation supplier). */
    const setOffer = (over: Record<string, unknown>) =>
      (container.resolve(SUPPLIER_OFFER_MODULE) as any).updateSupplierOffers({
        id: offerId,
        ...over,
      })
    const proposalBody = (
      proposed_minor: number,
      over: Record<string, unknown> = {}
    ) => ({
      store_id: storeA,
      variant_id: variant,
      mode: "admin",
      proposed_minor,
      reason_code: "supplier_cost_up",
      ...over,
    })
    const propose = async (
      proposed_minor: number,
      over: Record<string, unknown> = {}
    ) => {
      const r = await post("/proposals", proposalBody(proposed_minor, over))
      expect(r.status).toBe(201)
      return r.data.proposal
    }
    const applyIt = (id: string, store_id = storeA, h = admin) =>
      post(`/proposals/${id}/apply`, { store_id }, h)

    beforeAll(async () => {
      container = getContainer()
      const seed = await seedDemo(container)
      seedHandles = seed.product_handles
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: ["id", "variants.id"],
        filters: { handle: seed.product_handles[0] },
      })
      variant = (data[0] as any).variants[0].id

      const stores: string[] = []
      for (const [name, market, locales] of [
        ["Pricing store A", "nl", ["nl-NL"]],
        ["Pricing store B", "de", ["de-DE"]],
      ] as const)
        stores.push(
          (
            await storeSetup(container).createStore({
              name,
              market,
              locales,
              storefront_url: `https://${market}.pricing.example.test`,
              stock_location_id: seed.stock_location_id,
            })
          ).store.id
        )
      ;[storeA, storeB] = stores
      await setPrice(PRICE, storeA)
      await setPrice(3000, storeB)

      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "pricing-routes@example.test" })
      const bearer = (actor_id: string) => ({
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: actor_id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      })
      admin = bearer(user.id)
      ghost = bearer("user_deleted")
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "pricing test agent key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
      try {
        realGovernance = container.resolve(GOVERNANCE_PORT_KEY)
      } catch {
        realGovernance = null
      }
      container.register(GOVERNANCE_PORT_KEY, asValue(governance))
      container.register(EXCEPTION_PORT_KEY, asValue(exceptions))

      const [offer] = await (
        container.resolve(SUPPLIER_OFFER_MODULE) as any
      ).createSupplierOffers([
        {
          supplier_id: "sup_pricing_sim",
          external_variant_id: "ext_pricing_1",
          variant_id: variant,
          cost_currency: "eur",
          cost_amount_minor: "800",
          cost_includes_vat: false,
          cost_observed_at: new Date(),
          cost_status: "valid",
        },
      ])
      offerId = offer.id
      for (const s of [storeA, storeB])
        expect((await post("/cost-profiles", costProfile(s))).status).toBe(201)
    })

    beforeEach(() => {
      governance.decision = "allow"
      governance.calls = []
      governance.confirms = []
      exceptions.opened.length = 0
      container.register(GOVERNANCE_PORT_KEY, asValue(governance))
    })

    describe("auth", () => {
      it("decision routes refuse API keys and deleted users with 403", async () => {
        const p = await propose(2700)
        for (const h of [apiKey, ghost]) {
          expect((await post("/proposals", proposalBody(2700), h)).status).toBe(
            403
          )
          expect((await applyIt(p.id, storeA, h)).status).toBe(403)
          expect(
            (await post(`/proposals/${p.id}/reject`, { store_id: storeA }, h))
              .status
          ).toBe(403)
          expect(
            (await post(`/history/phist_x/rollback`, { store_id: storeA }, h))
              .status
          ).toBe(403)
          expect(
            (await post(`/alerts/run`, { store_id: storeA }, h)).status
          ).toBe(403)
          expect(
            (
              await post(
                `/alerts/palert_x/acknowledge`,
                { store_id: storeA },
                h
              )
            ).status
          ).toBe(403)
          expect((await post(`/experiments`, {}, h)).status).toBe(403)
          expect(
            (
              await post(
                `/competitors/collect`,
                { store_id: storeA, variant_ids: [variant] },
                h
              )
            ).status
          ).toBe(403)
        }
        expect(governance.calls).toEqual([])
        expect(await livePrice()).toBe(PRICE)
      })
    })

    describe("propose, apply, history", () => {
      it("proposes with a preview, applies through governance and the store service, verifies and records history", async () => {
        const p = await propose(2700)
        expect(p).toMatchObject({
          status: "proposed",
          current_minor: PRICE,
          proposed_minor: 2700,
          market: "nl",
          preview: expect.objectContaining({
            old_minor: PRICE,
            new_minor: 2700,
            label: "estimated",
            labels: ["TEST CONFIGURATION"],
          }),
        })
        const preview = await get(`/proposals/${p.id}?store_id=${storeA}`)
        expect(preview.data).toMatchObject({
          current_minor_now: PRICE,
          would_conflict: false,
        })
        expect(
          (
            await get(`/proposals?store_id=${storeA}&status=proposed`)
          ).data.proposals.map((x: any) => x.id)
        ).toEqual([p.id])

        const r = await applyIt(p.id)
        expect(r.status).toBe(200)
        expect(r.data.proposal.status).toBe("applied")
        expect(r.data.history).toMatchObject({
          old_minor: PRICE,
          new_minor: 2700,
          verification: "verified",
          verified_minor: 2700,
          policy_version: "fake-v1",
        })
        expect(await livePrice()).toBe(2700)
        expect(
          await new MedusaStorePrices(container).read(storeB, variant, null)
        ).toBe(3000)
        expect(governance.calls).toHaveLength(1)
        expect(governance.calls[0]).toMatchObject({
          actor: { type: "admin" },
          action: "price.apply",
          store_id: storeA,
          effect_mode: "live",
          params: {
            store_id: storeA,
            variant_id: variant,
            region_id: null,
            currency: "eur",
            expected_current_minor: PRICE,
            new_minor: 2700,
          },
          idempotency_key: `price.apply:${p.id}:1`,
        })
        expect(governance.confirms).toEqual([
          { key: `price.apply:${p.id}:1`, status: "succeeded" },
        ])
        const history = (await get(`/history?store_id=${storeA}`)).data.history
        expect(history).toHaveLength(1)
        expect((await applyIt(p.id)).data.code).toBe("proposal_not_open")
      })

      it("two applies on one price: one wins, the other gets 409 price_changed_since_proposal", async () => {
        const a = await propose(2700)
        const b = await propose(2600)
        const [ra, rb] = await Promise.all([applyIt(a.id), applyIt(b.id)])
        const statuses = [ra.status, rb.status].sort()
        expect(statuses).toEqual([200, 409])
        const loser = ra.status === 409 ? ra : rb
        const winner = ra.status === 200 ? a : b
        expect(loser.data).toMatchObject({
          code: "price_changed_since_proposal",
          expected_minor: PRICE,
          current_minor: winner.proposed_minor,
        })
        expect(await livePrice()).toBe(winner.proposed_minor)
        expect(
          (await get(`/history?store_id=${storeA}`)).data.history
        ).toHaveLength(1)
        const loserId = ra.status === 409 ? a.id : b.id
        expect(
          (await get(`/proposals/${loserId}?store_id=${storeA}`)).data.proposal
            .status
        ).toBe("stale")
      })

      it("a price changed elsewhere after the proposal: 409 price_changed, nothing written", async () => {
        const p = await propose(2700)
        await setPrice(2650)
        expect(
          (await get(`/proposals/${p.id}?store_id=${storeA}`)).data
            .would_conflict
        ).toBe(true)
        const r = await applyIt(p.id)
        expect(r.status).toBe(409)
        expect(r.data).toMatchObject({
          code: "price_changed_since_proposal",
          current_minor: 2650,
        })
        expect(await livePrice()).toBe(2650)
        expect(governance.confirms[0].status).toBe("failed")
      })

      it("a writer between the re-read and the write (AG-012-02d): the database compare-and-set refuses, 409, the other price stays", async () => {
        await setPrice(PRICE)
        const p = await propose(2700)
        const real = new MedusaStorePrices(container)
        // A writer outside pricing lands after apply's re-read, right before its write.
        const racing = Object.create(real)
        racing.write = async (...a: Parameters<typeof real.write>) => {
          await setPrice(2650)
          return real.write(...a)
        }
        container.register(STORE_PRICE_GATEWAY_KEY, asValue(racing))
        try {
          const r = await applyIt(p.id)
          expect(r.status).toBe(409)
          expect(r.data).toMatchObject({
            code: "price_changed_since_proposal",
            expected_minor: PRICE,
            current_minor: 2650,
          })
        } finally {
          container.register(STORE_PRICE_GATEWAY_KEY, asValue(undefined))
        }
        expect(await livePrice()).toBe(2650)
        expect(governance.confirms).toEqual([
          { key: `price.apply:${p.id}:1`, status: "failed" },
        ])
        expect(
          (await get(`/proposals/${p.id}?store_id=${storeA}`)).data.proposal
            .status
        ).toBe("stale")
      })

      it("store_launch compare-and-set is atomic in the database: a concurrent row update wins, the stale write is refused", async () => {
        await setPrice(PRICE)
        const setup = storeSetup(container)
        const row = { variant_id: variant, amount: 2700, currency: "eur" }
        // Wrong expectation: refused, nothing written.
        await expect(
          setup.setStorePriceIfUnchanged(storeA, row, 2400)
        ).rejects.toMatchObject({
          code: "price_changed_since_proposal",
          status: 409,
        })
        expect(await livePrice()).toBe(PRICE)

        // Another writer holds the row and changes it; our write waits on the
        // row lock and, once it commits, finds another amount.
        const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
        const store = await (container.resolve("store_launch") as any).getStore(
          storeA
        )
        const trx = await db.transaction()
        const [{ id }] = (
          await trx.raw(
            `select id from price where price_list_id = ? and deleted_at is null for update`,
            [store.price_list_id]
          )
        ).rows
        await trx.raw(
          `update price set amount = 26.50, raw_amount = '{"value":"26.50","precision":20}'::jsonb where id = ?`,
          [id]
        )
        let cas: Promise<string>
        try {
          cas = setup.setStorePriceIfUnchanged(storeA, row, PRICE).then(
            () => "written",
            (e) => e.code
          )
          // IR-W2-26: commit only once the CAS UPDATE waits on the row lock.
          const deadline = Date.now() + 10_000
          for (;;) {
            const w = await db.raw(
              `select count(*)::int as n from pg_locks where not granted and locktype in ('transactionid','tuple')`
            )
            if (w.rows[0].n > 0) break
            if (Date.now() > deadline)
              throw new Error("the CAS never waited on the row lock")
            await new Promise((r) => setTimeout(r, 25))
          }
          await trx.commit()
        } finally {
          if (!trx.isCompleted()) await trx.rollback()
        }
        expect(await cas).toBe("price_changed_since_proposal")
        expect(await livePrice()).toBe(2650)

        // Right expectation: written, and it reads back exactly.
        await setup.setStorePriceIfUnchanged(storeA, row, 2650)
        expect(await livePrice()).toBe(2700)
        await setPrice(PRICE)
      })

      it("an existing order keeps its price", async () => {
        const order = await container.resolve(Modules.ORDER).createOrders({
          currency_code: "eur",
          email: "buyer@example.test",
          items: [
            {
              title: "Synthetic item",
              quantity: 1,
              unit_price: 25,
              variant_id: variant,
            },
          ],
        } as any)
        const p = await propose(2700)
        expect((await applyIt(p.id)).status).toBe(200)
        const [after] = await container
          .resolve(Modules.ORDER)
          .listOrders({ id: (order as any).id }, { relations: ["items"] })
        expect(Number((after as any).items[0].unit_price)).toBe(25)
      })

      it("refuses a price under the minimum margin and a price without store price", async () => {
        const low = await post("/proposals", proposalBody(1600))
        expect(low.status).toBe(409)
        expect(low.data.code).toBe("margin_below_minimum")
        const other = await post(
          "/proposals",
          proposalBody(2700, { store_id: storeB })
        )
        expect(other.status).toBe(201)
        const noPrice = await post(
          "/proposals",
          proposalBody(2700, { region_id: "reg_unknown" })
        )
        expect(noPrice.data.code).toBe("store_price_missing")
        expect(
          (await post("/proposals", { ...proposalBody(2700), extra: 1 })).status
        ).toBe(400)
      })

      it("reject closes a proposal", async () => {
        const p = await propose(2700)
        const r = await post(`/proposals/${p.id}/reject`, { store_id: storeA })
        expect(r.data.proposal.status).toBe("rejected")
        expect((await applyIt(p.id)).data.code).toBe("proposal_not_open")
      })
    })

    describe("review fixes (IR-W2-03)", () => {
      it("cost data: future refused at create; stale refused at apply with 409 cost_stale", async () => {
        try {
          await setOffer({ cost_observed_at: new Date(Date.now() + 3600_000) })
          const future = await post("/proposals", proposalBody(2700))
          expect(future.status).toBe(409)
          expect(future.data.code).toBe("cost_observed_in_future")
          await setOffer({
            cost_observed_at: new Date(Date.now() - 2 * 3600_000),
          })
          const p = await propose(2700)
          const before = process.env.PRICING_COST_MAX_AGE_S
          process.env.PRICING_COST_MAX_AGE_S = "3600"
          try {
            const r = await applyIt(p.id)
            expect(r.status).toBe(409)
            expect(r.data).toMatchObject({
              code: "cost_stale",
              max_age_s: 3600,
            })
            expect(governance.calls).toEqual([])
          } finally {
            if (before === undefined) delete process.env.PRICING_COST_MAX_AGE_S
            else process.env.PRICING_COST_MAX_AGE_S = before
          }
        } finally {
          await setOffer({ cost_observed_at: new Date() })
        }
        expect(await livePrice()).toBe(PRICE)
      })

      it("only the newest change can be rolled back (409 rollback_not_head)", async () => {
        const first = (await applyIt((await propose(2700)).id)).data.history
        const second = (await applyIt((await propose(2800)).id)).data.history
        const r = await post(`/history/${first.id}/rollback`, {
          store_id: storeA,
        })
        expect(r.status).toBe(409)
        expect(r.data).toMatchObject({
          code: "rollback_not_head",
          head_history_id: second.id,
        })
        expect(
          (await post(`/history/${second.id}/rollback`, { store_id: storeA }))
            .status
        ).toBe(201)
      })

      it("experiment designs carry hypothesis, population, period, guardrails, evidence, stopping and analysis; a design without them is refused", async () => {
        const body = {
          store_id: storeA,
          variant_id: variant,
          name: "Price test C",
          metric: "conversion_rate",
          arms: [
            { label: "control", price_minor: 2500 },
            { label: "higher", price_minor: 2700 },
          ],
        }
        expect((await post("/experiments", body)).status).toBe(400)
        const bad = await post("/experiments", {
          ...body,
          design: { ...EXPERIMENT_DESIGN, target_population: "by_ethnicity" },
        })
        expect(bad.status).toBe(400)
        const ok = await post("/experiments", {
          ...body,
          design: EXPERIMENT_DESIGN,
        })
        expect(ok.status).toBe(201)
        expect(ok.data.experiment).toMatchObject({
          status: "design",
          design: {
            hypothesis: EXPERIMENT_DESIGN.hypothesis,
            stopping_conditions: ["margin_below_guardrail", "period_end"],
            outcome_analysis: "two_proportion_z",
          },
        })
        const listed = await get(`/experiments?store_id=${storeA}`)
        expect(listed.data.experiments[0].design.period.ends_at).toBe(
          EXPERIMENT_DESIGN.period.ends_at
        )
      })

      it("lists answer 404 store_not_found for an unknown store; experiments need an existing variant", async () => {
        for (const path of [
          "/proposals",
          "/history",
          "/alerts",
          "/competitors",
          "/experiments",
        ]) {
          const r = await get(`${path}?store_id=acstore_unknown`)
          expect([path, r.status, r.data.code]).toEqual([
            path,
            404,
            "store_not_found",
          ])
        }
        expect(
          (await post("/alerts/run", { store_id: "acstore_unknown" })).status
        ).toBe(404)
        const e = await post("/experiments", {
          store_id: storeA,
          variant_id: "variant_unknown",
          name: "Price test B",
          metric: "conversion_rate",
          arms: [
            { label: "control", price_minor: 2500 },
            { label: "higher", price_minor: 2700 },
          ],
          design: EXPERIMENT_DESIGN,
        })
        expect(e.status).toBe(404)
        expect(e.data.code).toBe("variant_not_found")
      })
    })

    describe("governance", () => {
      it("deny and require_approval: 403, nothing written", async () => {
        const p = await propose(2700)
        governance.decision = "deny"
        expect((await applyIt(p.id)).data).toMatchObject({
          code: "governance_denied",
          reasons: ["paused"],
        })
        governance.decision = "require_approval"
        expect((await applyIt(p.id)).data).toMatchObject({
          code: "approval_required",
          approval_request_id: "apr_fake_1",
        })
        expect(await livePrice()).toBe(PRICE)
        expect(governance.confirms).toEqual([])
      })

      it("the real governance module denies price.apply (level 0, no live changes)", async () => {
        const p = await propose(2700)
        container.register(GOVERNANCE_PORT_KEY, asValue(realGovernance))
        const r = await applyIt(p.id)
        expect(r.status).toBe(403)
        expect(r.data.code).toBe("governance_denied")
        expect(await livePrice()).toBe(PRICE)
      })
    })

    describe("rollback", () => {
      it("creates a new proposal to the old price; applying it restores the price; history is appended, never edited", async () => {
        const p = await propose(2700)
        const first = (await applyIt(p.id)).data.history
        const rb = await post(`/history/${first.id}/rollback`, {
          store_id: storeA,
        })
        expect(rb.status).toBe(201)
        expect(rb.data.proposal).toMatchObject({
          source: "rollback",
          current_minor: 2700,
          proposed_minor: PRICE,
          rollback_of_history_id: first.id,
        })
        expect(
          (await post(`/history/${first.id}/rollback`, { store_id: storeA }))
            .status
        ).toBe(200)
        expect((await applyIt(rb.data.proposal.id)).status).toBe(200)
        expect(await livePrice()).toBe(PRICE)
        const history = (await get(`/history?store_id=${storeA}`)).data.history
        expect(history).toHaveLength(2)
        expect(history[1]).toEqual(first)
        expect(history[0].prev_history_id).toBe(first.id)
        expect(
          (await post(`/history/${first.id}/rollback`, { store_id: storeA }))
            .data.code
        ).toBe("rollback_not_head")
      })
    })

    describe("store isolation", () => {
      it("a proposal of store A is invisible and immutable from store B", async () => {
        const p = await propose(2700)
        expect(
          (await get(`/proposals/${p.id}?store_id=${storeB}`)).status
        ).toBe(404)
        expect((await applyIt(p.id, storeB)).status).toBe(404)
        expect(
          (await post(`/proposals/${p.id}/reject`, { store_id: storeB })).status
        ).toBe(404)
        expect(
          (await get(`/proposals?store_id=${storeB}`)).data.proposals
        ).toEqual([])
        const h = (await applyIt(p.id)).data.history
        expect(
          (await post(`/history/${h.id}/rollback`, { store_id: storeB })).status
        ).toBe(404)
        expect((await get(`/history?store_id=${storeB}`)).data.history).toEqual(
          []
        )
      })
    })

    describe("alerts", () => {
      it("a margin under the minimum at the live price raises one alert and one exception through the bound port", async () => {
        await propose(2700)
        await setPrice(1500)
        const run = await post("/alerts/run", { store_id: storeA })
        expect(run.data).toMatchObject({ checked: 1, raised: 1, exceptions: 1 })
        expect(exceptions.opened[0]).toMatchObject({
          kind: "price_changed",
          reason_code: "margin_below_minimum",
          store_id: storeA,
        })
        const again = await post("/alerts/run", { store_id: storeA })
        expect(again.data).toMatchObject({
          raised: 0,
          refreshed: 1,
          exceptions: 0,
        })
        const open = (await get(`/alerts?store_id=${storeA}&status=open`)).data
          .alerts
        expect(open).toEqual([
          expect.objectContaining({
            kind: "margin_below_minimum",
            severity: "high",
          }),
        ])
        expect((await get(`/alerts?store_id=${storeB}`)).data.alerts).toEqual(
          []
        )
        expect(await livePrice()).toBe(1500)
      })

      it("an admin acknowledges an alert once; a repeat answers the first record; another store gets 404", async () => {
        await propose(2700)
        await setPrice(1500)
        await post("/alerts/run", { store_id: storeA })
        const [alert] = (await get(`/alerts?store_id=${storeA}&status=open`))
          .data.alerts
        expect(alert).toMatchObject({
          acknowledged_by: null,
          acknowledged_at: null,
        })
        const first = await post(`/alerts/${alert.id}/acknowledge`, {
          store_id: storeA,
        })
        expect(first.status).toBe(201)
        expect(first.data).toMatchObject({
          alert_id: alert.id,
          created: true,
          acknowledged_by: expect.stringMatching(/^user_/),
        })
        const again = await post(`/alerts/${alert.id}/acknowledge`, {
          store_id: storeA,
        })
        expect(again.status).toBe(200)
        expect(again.data).toMatchObject({
          created: false,
          acknowledged_by: first.data.acknowledged_by,
          acknowledged_at: first.data.acknowledged_at,
        })
        const listed = (await get(`/alerts?store_id=${storeA}`)).data.alerts
        expect(listed[0]).toMatchObject({
          id: alert.id,
          status: "open",
          acknowledged_by: first.data.acknowledged_by,
        })
        // Not the store's alert, unknown alert, bad body.
        expect(
          (await post(`/alerts/${alert.id}/acknowledge`, { store_id: storeB }))
            .status
        ).toBe(404)
        expect(
          (await post(`/alerts/palert_nope/acknowledge`, { store_id: storeA }))
            .status
        ).toBe(404)
        expect((await post(`/alerts/${alert.id}/acknowledge`, {})).status).toBe(
          400
        )
        // No price changed.
        expect(await livePrice()).toBe(1500)
      })
    })

    describe("competitors and experiments", () => {
      it("the competitor source is unavailable by default; nothing is collected", async () => {
        expect((await get(`/competitors?store_id=${storeA}`)).data).toEqual({
          source: { id: "unavailable", status: "unavailable" },
          observations: [],
        })
        expect(
          (
            await post("/competitors/collect", {
              store_id: storeA,
              variant_ids: [variant],
            })
          ).data
        ).toEqual({ status: "unavailable", source: "unavailable" })
      })

      it("an authorised simulation source records labelled observations", async () => {
        container.register(
          COMPETITOR_SOURCE_KEY,
          asValue({
            id: "sim_feed",
            status: "authorised",
            kind: "simulation",
            observe: async () => [
              {
                variant_id: variant,
                source_ref: "sim:1",
                price_minor: 2399,
                currency: "eur",
                observed_at: NOW_ISO(),
              },
            ],
          })
        )
        try {
          const r = await post("/competitors/collect", {
            store_id: storeA,
            variant_ids: [variant],
          })
          expect(r.data).toMatchObject({
            status: "collected",
            kind: "simulation",
            recorded: 1,
          })
          const list = (await get(`/competitors?store_id=${storeA}`)).data
          expect(list.observations[0]).toMatchObject({
            kind: "simulation",
            price_minor: 2399,
          })
        } finally {
          container.register(COMPETITOR_SOURCE_KEY, asValue(undefined))
        }
      })

      it("experiments are designs only and cannot start", async () => {
        const body = {
          store_id: storeA,
          variant_id: variant,
          name: "Price test A",
          metric: "conversion_rate",
          arms: [
            { label: "control", price_minor: 2500 },
            { label: "higher", price_minor: 2700 },
          ],
          design: EXPERIMENT_DESIGN,
        }
        const c = await post("/experiments", body)
        expect(c.status).toBe(201)
        expect(c.data.experiment.status).toBe("design")
        const s = await post(`/experiments/${c.data.experiment.id}/start`, {
          store_id: storeA,
        })
        expect(s.status).toBe(403)
        expect(s.data.code).toBe("decision_required")
        expect(
          (
            await post(`/experiments/${c.data.experiment.id}/start`, {
              store_id: storeB,
            })
          ).status
        ).toBe(404)
        expect(
          (await get(`/experiments?store_id=${storeA}`)).data.experiments
        ).toHaveLength(1)
        expect(
          (
            await post(`/experiments/${c.data.experiment.id}/cancel`, {
              store_id: storeA,
            })
          ).data.experiment.status
        ).toBe("cancelled")
        expect(await livePrice()).toBe(PRICE)
      })
    })

    describe("server-derived inputs (SEC-W2-01)", () => {
      it("the request cannot carry cost data, rules or evidence", async () => {
        for (const extra of [
          { cost_observed_at: NOW_ISO() },
          { inputs: { rule_set: costProfile(storeA).rule_set } },
          { rule_set: costProfile(storeA).rule_set },
          { evidence: { vat_bp: 0 } },
        ]) {
          const r = await post("/proposals", proposalBody(2700, extra))
          expect(r.status).toBe(400)
        }
      })

      it("stores the offer and profile it used; the approval binds margins, rules, cost time and inputs hash", async () => {
        const p = await propose(2700)
        expect(p.inputs.sources).toMatchObject({ supplier_offer_id: offerId })
        expect(p.inputs.cost_model.components.supplier_cost).toMatchObject({
          amount_minor: 800,
          source_ref: `supplier_offer:${offerId}`,
        })
        const view = (await get(`/proposals/${p.id}?store_id=${storeA}`)).data
          .approval_view
        expect(view).toMatchObject({
          old_minor: PRICE,
          new_minor: 2700,
          min_margin_bp: 2000,
          cost_sources: p.inputs.sources,
          inputs_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        })
        expect(view.cost_age_s).toBeGreaterThanOrEqual(0)
        expect(view.rule_results).toContainEqual({
          rule: "margin_minimum",
          result: "pass",
        })
        governance.decision = "require_approval"
        expect((await applyIt(p.id)).status).toBe(403)
        expect(governance.calls[0].params).toMatchObject({
          new_minor: 2700,
          old_margin_bp: view.old_margin_bp,
          new_margin_bp: view.new_margin_bp,
          min_margin_bp: 2000,
          rule_results: view.rule_results,
          cost_observed_at: view.cost_observed_at,
          cost_sources: view.cost_sources,
          inputs_hash: view.inputs_hash,
        })
        expect(governance.calls[0].data_observed_at).toBe(view.cost_observed_at)
      })

      it("a new cost profile gives a new proposal with a new hash", async () => {
        const first = await propose(2700)
        const add = await post("/cost-profiles", {
          ...costProfile(storeA),
          rule_set: {
            ...costProfile(storeA).rule_set,
            version: "rules-http-2",
          },
        })
        expect(add.status).toBe(201)
        const second = await propose(2700)
        expect(second.id).not.toBe(first.id)
        expect(second.inputs.rule_set.version).toBe("rules-http-2")
        expect(second.inputs.sources.cost_profile_id).toBe(
          add.data.cost_profile.id
        )
        const list = await get(`/cost-profiles?store_id=${storeA}`)
        expect(list.data.cost_profiles[0].id).toBe(add.data.cost_profile.id)
      })

      it("cost profiles: admin user only, scoped rules refused, unknown store 404", async () => {
        expect(
          (await post("/cost-profiles", costProfile(storeA), apiKey)).status
        ).toBe(403)
        const scoped = await post("/cost-profiles", {
          ...costProfile(storeA),
          rule_set: { ...costProfile(storeA).rule_set, market: "de" },
        })
        expect(scoped.status).toBe(400)
        expect(
          (await post("/cost-profiles", costProfile("acstore_missing"))).status
        ).toBe(404)
        expect(
          (await get("/cost-profiles?store_id=acstore_missing")).status
        ).toBe(404)
        const loose = await post("/cost-profiles", {
          ...costProfile(storeA),
          rule_set: {
            ...costProfile(storeA).rule_set,
            min_contribution_margin_bp: 1500,
          },
        })
        expect(loose.status).toBe(400)
      })

      it("a variant offer without a valid cost refuses the proposal", async () => {
        try {
          await setOffer({ cost_status: "stale" })
          const r = await post("/proposals", proposalBody(2700))
          expect(r.status).toBe(409)
          expect(r.data.code).toBe("cost_data_missing")
        } finally {
          await setOffer({ cost_status: "valid" })
        }
      })
    })

    describe("FINAL-03: missing cost holds, profitability alerts", () => {
      it("a variant with a store price and no proposal is held by a cost_data_missing alert; the other store is not", async () => {
        const query = container.resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({
          entity: "product",
          fields: ["id", "variants.id"],
          filters: { handle: seedHandles[1] },
        })
        const bare = (data[0] as any).variants[0].id as string
        await storeSetup(container).setStorePrices(storeA, [
          { variant_id: bare, amount: 2000, currency: "eur" },
        ])
        const pricing = container.resolve("ac_pricing") as any
        expect(await pricing.heldVariants(storeA, [bare])).toEqual([])
        const run = await post("/alerts/run", { store_id: storeA })
        expect(run.status).toBe(200)
        const open = (await get(`/alerts?store_id=${storeA}&status=open`)).data
          .alerts
        expect(open.filter((a: any) => a.variant_id === bare)).toEqual([
          expect.objectContaining({
            kind: "cost_data_missing",
            severity: "high",
            details: expect.objectContaining({ reason: "no_proposal" }),
          }),
        ])
        expect(
          exceptions.opened.some(
            (e: any) => e.reason_code === "cost_data_missing"
          )
        ).toBe(true)
        // IR-W2-273 L1: unproposed variants share one store exception
        const storeExc = exceptions.opened.filter(
          (e: any) =>
            e.reason_code === "cost_data_missing" &&
            e.subject_type === "pricing_store" &&
            e.subject_id === storeA
        )
        expect(storeExc).toHaveLength(1)
        expect(
          exceptions.opened.filter(
            (e: any) =>
              e.subject_type === "pricing_alert" &&
              e.evidence?.reason === "no_proposal"
          )
        ).toEqual([])
        expect(
          await pricing.heldVariants(storeA, [bare, "variant_not_priced"])
        ).toEqual([bare])
        expect(await pricing.heldVariants(storeB, [bare])).toEqual([])
        // idempotent: a second run refreshes, never duplicates
        await post("/alerts/run", { store_id: storeA })
        const again = (await get(`/alerts?store_id=${storeA}&status=open`)).data
          .alerts
        expect(again.filter((a: any) => a.variant_id === bare)).toHaveLength(1)
      })

      it("refund-rate and shipping statistics are counted per store from real orders and measurements", async () => {
        const pricing = container.resolve("ac_pricing") as any
        const store = await (
          container.resolve(STORE_LAUNCH_MODULE) as any
        ).getStore(storeA)
        const other = await (
          container.resolve(STORE_LAUNCH_MODULE) as any
        ).getStore(storeB)
        const orders = container.resolve(Modules.ORDER) as any
        const mk = async (channel: string) =>
          (
            await orders.createOrders({
              currency_code: "eur",
              sales_channel_id: channel,
              items: [{ title: "Simulated item", quantity: 1, unit_price: 10 }],
            })
          ).id as string
        const [o1, o2, o3] = [
          await mk(store.sales_channel_id),
          await mk(store.sales_channel_id),
          await mk(store.sales_channel_id),
        ]
        const foreign = await mk(other.sales_channel_id)
        const pg: any = container.resolve(
          ContainerRegistrationKeys.PG_CONNECTION
        )
        const now = new Date()
        const refund = (
          order_id: string,
          store_id: string,
          minor: string,
          key: string
        ) =>
          pg.raw(
            `insert into "measurement_order_refund" ("id","store_id","order_id","gross_refund_minor","idempotency_key","request_hash","source_note_code","entered_by","entered_at")
             values (?,?,?,?,?,?,?,?,?)`,
            [
              `mor_${key}`,
              store_id,
              order_id,
              minor,
              key,
              key,
              "invoice",
              "user_t",
              now,
            ]
          )
        await refund(o1, storeA, "500", "k1")
        await refund(o1, storeA, "-500", "k2") // corrected to zero: not refunded
        await refund(o2, storeA, "300", "k3")
        await refund(foreign, storeB, "900", "k4")
        const since = new Date(now.getTime() - 86_400_000)
        expect(
          await pricing.refundRateStats(storeA, store.sales_channel_id, since)
        ).toEqual({ orders: expect.any(Number), refunded_orders: 1 })
        const a = await pricing.refundRateStats(
          storeA,
          store.sales_channel_id,
          since
        )
        expect(a.orders).toBeGreaterThanOrEqual(3)
        expect(
          await pricing.refundRateStats(storeB, other.sales_channel_id, since)
        ).toMatchObject({ refunded_orders: 1 })
        // IR-W2-273 L3: the end of the window is exclusive and lags behind
        // now; these orders are newer than the end, so nothing is counted
        const lagged = new Date(now.getTime() - 3_600_000)
        expect(
          await pricing.refundRateStats(
            storeA,
            store.sales_channel_id,
            new Date(lagged.getTime() - 30 * 86_400_000),
            lagged
          )
        ).toEqual({ orders: 0, refunded_orders: 0 })
        // an end after the orders counts the same as the open window
        expect(
          await pricing.refundRateStats(
            storeA,
            store.sales_channel_id,
            since,
            new Date(Date.now() + 60_000)
          )
        ).toEqual(a)
        // an empty or inverted window fails closed
        await expect(
          pricing.refundRateStats(storeA, store.sales_channel_id, since, since)
        ).rejects.toMatchObject({ code: "invalid_request" })
        expect(o3).toBeTruthy()

        const line = (
          id: string,
          store_id: string,
          value: string,
          at: Date,
          kind = "shipping_cost_minor"
        ) =>
          pg.raw(
            `insert into "measurement_entry" ("id","kind","store_id","order_id","order_line_id","value","source_note_code","entered_by","entered_at")
             values (?,?,?,?,?,?,?,?,?)`,
            [
              `me_${id}`,
              kind,
              store_id,
              o1,
              `line_${id}`,
              value,
              "invoice",
              "user_t",
              at,
            ]
          )
        const days = (n: number) => new Date(now.getTime() - n * 86_400_000)
        await line("r1", storeA, "700", days(2))
        await line("r2", storeA, "900", days(10))
        await line("p1", storeA, "600", days(40))
        await line("p2", storeA, "600", days(50))
        await line("old", storeA, "999", days(70)) // outside both windows
        await line("bad", storeA, "12x", days(3)) // not an amount: ignored
        await line("fx", storeA, "999", days(3), "refund_minor") // other kind
        await line("other", storeB, "999", days(3))
        expect(await pricing.shippingStats(storeA, now, 30)).toEqual({
          recent_count: 2,
          recent_sum_minor: 1600,
          prior_count: 2,
          prior_sum_minor: 1200,
        })
      })
    })
  },
})
