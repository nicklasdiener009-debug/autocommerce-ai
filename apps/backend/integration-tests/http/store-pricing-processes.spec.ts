import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  Modules,
  PriceListStatus,
  PriceListType,
  ProductStatus,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createPriceListsWorkflow,
  createProductsWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, NL_ADDRESS, TEST_EMAIL } from "../helpers"
import {
  startServerProcess,
  storeCall,
  type ServerProcess,
} from "../fixtures/store-processes"
import {
  seedDemo,
  SHIPPING_PROFILE_NAME,
  type SeedResult,
} from "../../src/scripts/seed-demo"
import { GPSR_SAFETY } from "../fixtures/gpsr"

/**
 * Spike case 4 (docs/org/reports/PROMPT-007/multi-store-pricing-spike.md
 * section 3.1, product-lifecycle.md section 7.2): the API server runs in its
 * own process (fixtures/store-api-server.ts) while another process, this test
 * process, writes the FIRST `sales_channel_id` price rule.
 *
 * Medusa 2.23.1's PricingRepository caches the names of known rule attributes
 * per process once a price context has more than 10 values, and drops context
 * keys missing from that list. Only a price write in the same process clears
 * it. This pins what that means today, so an upgrade that changes it fails
 * here: the running server keeps charging the base price on a full cart
 * (email, address, shipping) until it is restarted, while product pages
 * (under 10 values) already show the store price.
 */

applyTestEnv()
jest.setTimeout(300 * 1000)

const BASE = 20
const STORE_PRICE = 25
const HANDLE = "second-process-product"
const SERVER_PORT = 12300 + Number(process.env.JEST_WORKER_ID ?? 1)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer, dbConfig }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let variantId: string
    let productId: string

    async function storeRuleCount() {
      const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
      const { rows } = await pg.raw(
        `select count(*)::int as n from price_list_rule
          where attribute = 'sales_channel_id' and deleted_at is null`
      )
      return rows[0].n as number
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const [profile] = await container
        .resolve(Modules.FULFILLMENT)
        .listShippingProfiles({ name: SHIPPING_PROFILE_NAME })
      const { result } = await createProductsWorkflow(container).run({
        input: {
          products: [
            {
              title: "Second process product",
                metadata: { ac_safety: GPSR_SAFETY },
              handle: HANDLE,
              status: ProductStatus.PUBLISHED,
              shipping_profile_id: profile.id,
              sales_channels: [{ id: seed.sales_channel_id }],
              options: [{ title: "Type", values: ["Standard"] }],
              variants: [
                {
                  title: "Standard",
                  sku: "TEST-SECOND-PROCESS",
                  manage_inventory: false,
                  options: { Type: "Standard" },
                  prices: [{ currency_code: "eur", amount: BASE }],
                },
              ],
            },
          ],
        },
      })
      productId = result[0].id
      variantId = result[0].variants[0].id
    })

    it("case 4: a store price written by another process reaches a full cart only after a restart", async () => {
      const key = seed.publishable_key
      const market = `region_id=${seed.region_ids.nl}&country_code=nl`
      let server: ServerProcess | undefined

      /** Both calls go to the separate server process. */
      const call = (method: "GET" | "POST", route: string, body?: unknown) =>
        storeCall(server!.baseUrl, key, method, route, body)

      const pagePrice = async () => {
        const res = await call("GET", `/store/products/${productId}?${market}`)
        expect(res.status).toBe(200)
        return res.data.product.variants[0].calculated_price.calculated_amount
      }

      /** A cart with email, address and shipping: more than 10 values. */
      const fullCart = async () => {
        const created = await call("POST", "/store/carts", {
          region_id: seed.region_ids.nl,
        })
        expect(created.status).toBe(200)
        const id = created.data.cart.id as string
        const added = await call("POST", `/store/carts/${id}/line-items`, {
          variant_id: variantId,
          quantity: 1,
        })
        expect(added.status).toBe(200)
        const full = await call("POST", `/store/carts/${id}`, {
          email: TEST_EMAIL,
          shipping_address: NL_ADDRESS,
          billing_address: NL_ADDRESS,
        })
        expect(full.status).toBe(200)
        const options = await call(
          "GET",
          `/store/shipping-options?cart_id=${id}`
        )
        expect(options.status).toBe(200)
        const shipped = await call(
          "POST",
          `/store/carts/${id}/shipping-methods`,
          { option_id: options.data.shipping_options[0].id }
        )
        expect(shipped.status).toBe(200)
        return {
          id,
          lineId: added.data.cart.items[0].id as string,
          added: added.data.cart.items[0].unit_price as number,
        }
      }

      /** Reprices the full cart's line; returns its unit price. */
      const reprice = async (
        cart: { id: string; lineId: string },
        quantity: number
      ) => {
        const res = await call(
          "POST",
          `/store/carts/${cart.id}/line-items/${cart.lineId}`,
          { quantity }
        )
        expect(res.status).toBe(200)
        expect(res.data.cart.items[0].quantity).toBe(quantity)
        return res.data.cart.items[0].unit_price as number
      }

      try {
        // 1. The API server runs and has priced a full cart: no store rule yet.
        server = await startServerProcess(dbConfig.clientUrl, SERVER_PORT)
        expect(await storeRuleCount()).toBe(0)
        const before = await fullCart()
        expect(await reprice(before, 2)).toBe(BASE)
        expect(await pagePrice()).toBe(BASE)

        // 2. Another process (this one) writes the first store price rule.
        // `type` is not in the workflow's input type but reaches the module.
        const list = {
          title: `Store price ${STORE_PRICE}`,
          description: "Test store price (second process)",
          type: PriceListType.OVERRIDE,
          status: PriceListStatus.ACTIVE,
          rules: { sales_channel_id: [seed.sales_channel_id] },
          prices: [
            {
              variant_id: variantId,
              currency_code: "eur",
              amount: STORE_PRICE,
            },
          ],
        }
        const { result } = await createPriceListsWorkflow(container).run({
          input: { price_lists_data: [list] },
        })
        expect(result[0].type).toBe(PriceListType.OVERRIDE)
        expect(await storeRuleCount()).toBe(1)
        expect(server.child.exitCode).toBeNull()

        // The writing process itself prices the full cart correctly...
        const ownApi = {
          validateStatus: () => true,
          headers: { "x-publishable-api-key": key },
        }
        const own = await api.post(
          `/store/carts/${before.id}/line-items/${before.lineId}`,
          { quantity: 4 },
          ownApi
        )
        expect(own.status).toBe(200)
        expect(own.data.cart.items[0].unit_price).toBe(STORE_PRICE)

        // 3. ...the running server shows the store price on the page (under
        // 10 values) but keeps the base price on every full cart.
        expect(await pagePrice()).toBe(STORE_PRICE)
        expect(await reprice(before, 3)).toBe(BASE)
        const after = await fullCart()
        expect(await reprice(after, 2)).toBe(BASE)

        // 4. After a restart the same server prices both carts correctly.
        await server.stop()
        server = await startServerProcess(dbConfig.clientUrl, SERVER_PORT)
        expect(await reprice(before, 5)).toBe(STORE_PRICE)
        expect(await reprice(after, 3)).toBe(STORE_PRICE)
        expect(await pagePrice()).toBe(STORE_PRICE)
        const fresh = await fullCart()
        expect(fresh.added).toBe(STORE_PRICE)
        expect(await reprice(fresh, 2)).toBe(STORE_PRICE)
      } finally {
        await server?.stop()
      }
    })
  },
})
