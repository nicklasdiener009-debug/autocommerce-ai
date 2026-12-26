import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { linkProductsToSalesChannelWorkflow } from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo } from "../../src/scripts/seed-demo"
import pricingAlertsJob from "../../src/jobs/pricing-alerts"
import { storeSetup } from "../../src/modules/store-launch/setup"
import e2eCostData, { E2E_COST_PROFILE } from "../fixtures/e2e-cost-data"

/**
 * FIX-e2e-storeb-cost-data. The hourly `pricing-alerts` job (minute :17)
 * holds a store-priced variant that has no pricing proposal with cost data
 * (FINAL-03, `cost_data_missing` / `no_proposal`); add-to-cart then answers
 * 409 `product_not_available`. That is what turned the e2e store B journey
 * red whenever it crossed :17. Real routes, workflows, job function and
 * Store API; the job is invoked directly, its schedule is not touched.
 * `E2E_COST_PROFILE` is the cost data the e2e setup gives its products.
 */

applyTestEnv()
jest.setTimeout(240 * 1000)

const PRICE = 2500
const BASE = "/admin/ac/pricing"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let regionId: string
    let variant: string
    let product: string
    const ok = { validateStatus: () => true }
    const keys: Record<string, string> = {}
    const stores: Record<string, string> = {}

    const adminPost = (p: string, b: unknown) =>
      api.post(`${BASE}${p}`, b, { ...ok, ...admin })

    async function makeStore(name: string, market: "nl" | "de") {
      const { store } = await storeSetup(container).createStore({
        name,
        market,
        locales: [market === "nl" ? "nl-NL" : "de-DE"],
        storefront_url: `https://${name.replace(/\W/g, "-")}.example.test`,
      })
      await storeSetup(container).setStorePrices(store.id, [
        { variant_id: variant, amount: PRICE, currency: "eur" },
      ])
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: store.sales_channel_id, add: [product] },
      })
      keys[store.id] = (
        await container
          .resolve(Modules.API_KEY)
          .retrieveApiKey(store.publishable_key_id)
      ).token
      stores[name] = store.id
      return store.id
    }

    const addToCart = async (storeId: string) => {
      const h = { ...ok, headers: { "x-publishable-api-key": keys[storeId] } }
      const c = await api.post("/store/carts", { region_id: regionId }, h)
      expect(c.status).toBe(200)
      return api.post(
        `/store/carts/${c.data.cart.id}/line-items`,
        { variant_id: variant, quantity: 1 },
        h
      )
    }
    const openAlerts = async (storeId: string) =>
      (
        await api.get(`${BASE}/alerts?store_id=${storeId}&status=open`, {
          ...ok,
          ...admin,
        })
      ).data.alerts as { kind: string; variant_id: string }[]

    beforeAll(async () => {
      container = getContainer()
      const seed = await seedDemo(container)
      regionId = seed.region_ids.nl
      const { data } = await container
        .resolve(ContainerRegistrationKeys.QUERY)
        .graph({
          entity: "product",
          fields: ["id", "variants.id"],
          filters: { handle: seed.product_handles[0] },
        })
      product = (data[0] as any).id
      variant = (data[0] as any).variants[0].id
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "cost-data-hold@example.test" })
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
      await makeStore("Hold store without cost data", "nl")
      await makeStore("Hold store with cost data", "nl")
      // Control: before the job runs, both stores sell the variant.
      for (const id of Object.values(stores))
        expect((await addToCart(id)).status).toBe(200)

      // The e2e cost data of the second store: a supplier offer with a valid
      // cost, a cost profile and one proposal (never applied).
      const withData = stores["Hold store with cost data"]
      process.env.AC_E2E_FIXTURES = "1"
      process.env.AC_ENVIRONMENT ??= "test"
      await e2eCostData({ container, args: [variant] } as never)
      const cp = await adminPost("/cost-profiles", {
        store_id: withData,
        ...E2E_COST_PROFILE.profile,
      })
      expect([cp.status, cp.data.code, cp.data.message]).toEqual([
        201,
        undefined,
        undefined,
      ])
      const p = await adminPost("/proposals", {
        store_id: withData,
        variant_id: variant,
        mode: "admin",
        proposed_minor: PRICE + E2E_COST_PROFILE.proposal_step_minor,
        reason_code: "supplier_cost_up",
      })
      expect([p.status, p.data.code]).toEqual([201, undefined])

      // The real job function, once (what the schedule runs at :17).
      await pricingAlertsJob(container as never)
    })

    it("a store price without a proposal is held: cost_data_missing, add-to-cart 409 product_not_available", async () => {
      const id = stores["Hold store without cost data"]
      expect(await openAlerts(id)).toEqual([
        expect.objectContaining({
          kind: "cost_data_missing",
          variant_id: variant,
        }),
      ])
      const add = await addToCart(id)
      expect([add.status, add.data.code]).toEqual([
        409,
        "product_not_available",
      ])
    })

    it("a store price with the e2e cost data (offer, profile, proposal) is not held and adds to the cart", async () => {
      const id = stores["Hold store with cost data"]
      expect(await openAlerts(id)).toEqual([])
      const add = await addToCart(id)
      expect([add.status, add.data.code]).toEqual([200, undefined])
    })
  },
})
