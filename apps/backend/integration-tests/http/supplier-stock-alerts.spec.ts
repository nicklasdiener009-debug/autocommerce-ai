import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
  ProductStatus,
} from "@medusajs/framework/utils"
import {
  linkProductsToSalesChannelWorkflow,
  updateProductsWorkflow,
} from "@medusajs/medusa/core-flows"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo } from "../../src/scripts/seed-demo"
import { storeSetup } from "../../src/modules/store-launch/setup"
import { SUPPLIER_OFFER_MODULE } from "../../src/modules/supplier-offer"
import supplierStockAlerts from "../../src/jobs/supplier-stock-alerts"

/**
 * AG-009-09: the stock alert job against the real modules. A published product
 * of one store has one variant with low stock and one with stale stock; the
 * job (off by default) opens one exception each, reruns add none, and the
 * admin exceptions API lists them.
 */
applyTestEnv()
jest.setTimeout(240 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    const ok = { validateStatus: () => true }
    let container: MedusaContainer
    let store_id = ""
    let admin: { headers: Record<string, string> }
    const variants: string[] = []

    const list = async () =>
      (
        await api.get(
          `/admin/ac/exceptions?store_id=${store_id}&kind=inventory_shortage`,
          { ...ok, ...admin }
        )
      ).data

    beforeAll(async () => {
      container = getContainer()
      const seed = await seedDemo(container)
      const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
      const { data } = await query.graph({
        entity: "product",
        fields: ["id", "variants.id"],
        filters: { handle: seed.product_handles.slice(0, 2) },
      })
      const products = data as { id: string; variants: { id: string }[] }[]
      variants.push(...products.map((p) => p.variants[0].id))
      expect(variants).toHaveLength(2)

      const { store } = await storeSetup(container).createStore({
        name: "Stock alerts",
        market: "nl",
        locales: ["nl-NL"],
        storefront_url: "https://stock.alerts.example.test",
        stock_location_id: seed.stock_location_id,
      })
      store_id = store.id
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: store.sales_channel_id, add: products.map((p) => p.id) },
      })
      await updateProductsWorkflow(container).run({
        input: {
          selector: { id: products.map((p) => p.id) },
          update: { status: ProductStatus.PUBLISHED },
        },
      })

      const now = Date.now()
      await (
        container.resolve(SUPPLIER_OFFER_MODULE) as any
      ).createSupplierOffers([
        {
          supplier_id: "stock-alerts",
          external_variant_id: "EXT-LOW",
          variant_id: variants[0],
          stock_state: "in_stock",
          stock_quantity: 1,
          stock_observed_at: new Date(now - 60000),
        },
        {
          supplier_id: "stock-alerts",
          external_variant_id: "EXT-OLD",
          variant_id: variants[1],
          stock_state: "in_stock",
          stock_quantity: 500,
          stock_observed_at: new Date(now - 3 * 86400000),
        },
      ])

      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "stock-alerts@example.test" })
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

    it("does nothing while the switch is off", async () => {
      delete process.env.SUPPLIER_STOCK_ALERTS_ENABLED
      await supplierStockAlerts(container)
      expect((await list()).count).toBe(0)
    })

    it("opens deduplicated exceptions when on, alert only", async () => {
      process.env.SUPPLIER_STOCK_ALERTS_ENABLED = "true"
      process.env.SUPPLIER_STOCK_ALERT_LOW_THRESHOLD = "3"
      process.env.SUPPLIER_STOCK_ALERT_MAX_AGE_MINUTES = "1440"
      try {
        await supplierStockAlerts(container)
        await supplierStockAlerts(container)
      } finally {
        delete process.env.SUPPLIER_STOCK_ALERTS_ENABLED
        delete process.env.SUPPLIER_STOCK_ALERT_LOW_THRESHOLD
        delete process.env.SUPPLIER_STOCK_ALERT_MAX_AGE_MINUTES
      }
      const body = await list()
      expect(body.count).toBe(2)
      expect(body.exceptions.map((e: any) => e.reason_code).sort()).toEqual([
        "stock_low",
        "stock_stale",
      ])
      const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
      const { data } = await query.graph({
        entity: "variant",
        fields: ["id", "product.status"],
        filters: { id: variants },
      })
      expect(data.every((v: any) => v.product.status === "published")).toBe(
        true
      )
    })
  },
})
