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
import { COST_COMPONENT_KEYS } from "../../src/lib/pricing/cost-model"
import { storeSetup } from "../../src/modules/store-launch/setup"
import { MedusaStorePrices } from "../../src/workflows/pricing/store-prices"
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

const costModel = (store_id: string, variant_id: string) => ({
  version: "cost-v1",
  variant_id,
  store_id,
  market: "nl",
  currency: "eur",
  components: Object.fromEntries(
    COST_COMPONENT_KEYS.map((k) => [
      k,
      {
        amount_minor:
          k === "supplier_cost"
            ? 800
            : k === "supplier_shipping"
              ? 300
              : k === "payment_fee"
                ? 60
                : 0,
        currency: "eur",
        class: "known",
        source_ref: `fixture:${k}`,
      },
    ])
  ),
})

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
    const inputs = (store_id = storeA) => ({
      cost_model: costModel(store_id, variant),
      rule_set: {
        version: "rules-http-1",
        min_contribution_margin_bp: 2000,
        max_change_bp: 2000,
        min_hours_between_changes: 0,
        rounding: "none",
      },
      evidence: {
        vat_bp: 2100,
        vat_basis: "test_configuration",
        fee_schedule: { fee_bp: 150, fee_fixed_minor: 25, class: "known" },
        competitor: { status: "unavailable" },
        demand: { status: "unavailable" },
      },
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
      cost_observed_at: NOW_ISO(),
      inputs: inputs(),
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
          idempotency_key: `price.apply:${p.id}`,
        })
        expect(governance.confirms).toEqual([
          { key: `price.apply:${p.id}`, status: "succeeded" },
        ])
        const history = (await get(`/history?store_id=${storeA}`)).data.history
        expect(history).toHaveLength(1)
        expect((await applyIt(p.id)).data.code).toBe("proposal_not_open")
      })

      it("two applies on one price: one wins, the other gets 409 price_changed", async () => {
        const a = await propose(2700)
        const b = await propose(2600)
        const [ra, rb] = await Promise.all([applyIt(a.id), applyIt(b.id)])
        const statuses = [ra.status, rb.status].sort()
        expect(statuses).toEqual([200, 409])
        const loser = ra.status === 409 ? ra : rb
        const winner = ra.status === 200 ? a : b
        expect(loser.data).toMatchObject({
          code: "price_changed",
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
          code: "price_changed",
          current_minor: 2650,
        })
        expect(await livePrice()).toBe(2650)
        expect(governance.confirms[0].status).toBe("failed")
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
          proposalBody(2700, {
            store_id: storeB,
            inputs: {
              ...inputs(storeB),
              cost_model: { ...costModel(storeB, variant), market: "de" },
            },
          })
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
        ).toBe("nothing_to_roll_back")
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
  },
})
