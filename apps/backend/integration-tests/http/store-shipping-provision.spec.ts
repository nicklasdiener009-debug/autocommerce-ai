import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  Modules,
  generateJwtToken,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createInventoryLevelsWorkflow,
  createStockLocationsWorkflow,
  linkProductsToSalesChannelWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  TEST_EMAIL,
  TEST_ENV,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { StoreSetup } from "../../src/modules/store-launch/setup"

/**
 * B169-12: provisioning a store through the registry gives it shipping on its
 * stock location. Store 2 sits on its own, empty stock location; its markets
 * (NL, DE) get the D-045 option, a Stripe TEST checkout (local fixture server)
 * starts, store 1 is untouched and a repeat run creates nothing.
 */

applyTestEnv()
process.env.STORE_REGISTRY_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(240 * 1000)

const SKU = "DEMO-MUG-STD"
const stripe = new StripeFixtureServer()
beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

const spec = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  brand: `${name} brand`,
  niche: "kitchen tools",
  markets: ["nl", "de"],
  languages: ["nl-NL", "de-DE"],
  currencies: ["eur"],
  storefront_url: "https://store-two.example.test",
  policy_refs: {
    terms: "terms-v1",
    privacy: "privacy-v1",
    returns: "returns-v1",
    imprint: "imprint-v1",
  },
  ...over,
})

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }
    const asKey = (key: string) => ({
      validateStatus: () => true,
      headers: { "x-publishable-api-key": key },
    })

    const countOptions = async () =>
      (
        await container
          .resolve(ContainerRegistrationKeys.PG_CONNECTION)
          .raw(
            `select count(*)::int n from shipping_option where deleted_at is null`
          )
      ).rows[0].n as number

    async function variant() {
      const { data } = await container
        .resolve(ContainerRegistrationKeys.QUERY)
        .graph({
          entity: "product_variant",
          fields: ["id", "product_id", "inventory_items.inventory_item_id"],
          filters: { sku: SKU },
        })
      return data[0] as any
    }

    async function cartWithOptions(key: string) {
      const v = await variant()
      const created = await api.post(
        "/store/carts",
        { region_id: seed.region_ids.nl },
        asKey(key)
      )
      expect(created.status).toBe(200)
      const id = created.data.cart.id as string
      const add = await api.post(
        `/store/carts/${id}/line-items`,
        { variant_id: v.id, quantity: 1 },
        asKey(key)
      )
      expect(add.status).toBe(200)
      const upd = await api.post(
        `/store/carts/${id}`,
        {
          email: TEST_EMAIL,
          shipping_address: NL_ADDRESS,
          billing_address: NL_ADDRESS,
        },
        asKey(key)
      )
      expect(upd.status).toBe(200)
      const opts = await api.get(
        `/store/shipping-options?cart_id=${id}`,
        asKey(key)
      )
      return { id, options: (opts.data.shipping_options ?? []) as any[] }
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "shipping-provision@example.test" })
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
    })

    it("a store on a new stock location gets NL and DE shipping; checkout starts; store 1 and repeats are untouched", async () => {
      // Store 1 before.
      const one = await cartWithOptions(seed.publishable_key)
      expect(one.options).toHaveLength(1)
      const oneBefore = one.options.map((o) => o.id)
      const optionsBefore = await countOptions()

      // A new, empty stock location (no fulfilment set, no options).
      const {
        result: [loc],
      } = await createStockLocationsWorkflow(container).run({
        input: {
          locations: [
            {
              name: "Store two warehouse (virtual)",
              address: {
                address_1: "Virtual (test only)",
                city: "Amsterdam",
                country_code: "nl",
              },
            },
          ],
        },
      })
      const v = await variant()
      await createInventoryLevelsWorkflow(container).run({
        input: {
          inventory_levels: [
            {
              inventory_item_id: v.inventory_items[0].inventory_item_id,
              location_id: loc.id,
              stocked_quantity: 50,
            },
          ],
        },
      })

      const body = { spec: spec("Shipping two", { stock_location_id: loc.id }) }
      const res = await api.post("/admin/ac/store-registry", body, {
        ...ok,
        ...admin,
      })
      expect(JSON.stringify([res.status, res.data])).toContain("[201")
      const profile = res.data.profile
      // Sell one product at the store's own price (a store sells only at its own price).
      const setup = new StoreSetup(container)
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: profile.sales_channel_id, add: [v.product_id] },
      })
      await setup.setStorePrices(profile.id, [
        { variant_id: v.id, amount: 1500, currency: "eur" },
      ])
      const key = (
        await container
          .resolve(Modules.API_KEY)
          .listApiKeys({ id: [profile.publishable_key_id] })
      )[0].token

      const two = await cartWithOptions(key)
      expect(two.options).toHaveLength(1)
      expect(two.options[0].name).toBe("Standard shipping")
      // NL 4.95 incl. VAT for a cart below the free-shipping threshold.
      expect(two.options[0].amount).toBeCloseTo(4.95, 2)
      // New rows: the NL and DE options on the new location's own set.
      const afterFirst = await countOptions()
      expect(afterFirst).toBe(optionsBefore + 2)

      // Stripe TEST checkout (local fixture server) in store 2.
      const sm = await api.post(
        `/store/carts/${two.id}/shipping-methods`,
        { option_id: two.options[0].id },
        asKey(key)
      )
      expect(sm.status).toBe(200)
      stripe.reset()
      const start = await api.post(
        `/store/ac/checkout/${two.id}/start`,
        {},
        asKey(key)
      )
      expect([start.status, start.data.code]).toEqual([200, undefined])
      expect(stripe.sessions.size).toBe(1)

      // Store 1 is unchanged.
      const oneAfter = await cartWithOptions(seed.publishable_key)
      expect(oneAfter.options.map((o) => o.id)).toEqual(oneBefore)

      // The same spec again changes nothing.
      const again = await api.post("/admin/ac/store-registry", body, {
        ...ok,
        ...admin,
      })
      expect(again.status).toBe(200)
      expect(await countOptions()).toBe(afterFirst)
    })

    it("only the store's own markets get an option; a second store on the same location adds nothing", async () => {
      const {
        result: [loc],
      } = await createStockLocationsWorkflow(container).run({
        input: {
          locations: [
            {
              name: "Store three warehouse (virtual)",
              address: {
                address_1: "Virtual (test only)",
                city: "Amsterdam",
                country_code: "nl",
              },
            },
          ],
        },
      })
      const before = await countOptions()
      const nlOnly = (name: string) => ({
        spec: spec(name, {
          stock_location_id: loc.id,
          markets: ["nl"],
          languages: ["nl-NL"],
          storefront_url: `https://${name.replace(/ /g, "-")}.example.test`,
        }),
      })
      const first = await api.post(
        "/admin/ac/store-registry",
        nlOnly("Shipping three"),
        { ...ok, ...admin }
      )
      expect(first.status).toBe(201)
      expect(await countOptions()).toBe(before + 1)
      const second = await api.post(
        "/admin/ac/store-registry",
        nlOnly("Shipping four"),
        { ...ok, ...admin }
      )
      expect(second.status).toBe(201)
      expect(await countOptions()).toBe(before + 1)
    })
  },
})
