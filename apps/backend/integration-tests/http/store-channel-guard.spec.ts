import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createProductsWorkflow,
  linkProductsToSalesChannelWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { storeSetup } from "../../src/modules/store-launch/setup"

/**
 * AG-007-12 (security review S-01, S-04): Medusa's own admin routes cannot put
 * a product into a store's sales channel, change a store-linked product's
 * status, channels or variants, or change a store key's channels. Both a
 * signed-in user and a secret API key get 403 `store_channels_managed`, and
 * the store's shoppers never see the product. Products outside every store
 * channel keep the normal admin behaviour.
 */

applyTestEnv()
process.env.STORES_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(300 * 1000)

const MANAGED = "store_channels_managed"

type Store = {
  id: string
  sales_channel_id: string
  publishable_key_id: string
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let store: Store
    let storeKey = ""
    const actors: Record<string, { headers: Record<string, string> }> = {}
    const ok = { validateStatus: () => true }
    let n = 0

    const query = () => container.resolve(ContainerRegistrationKeys.QUERY)

    /** A draft with a base price of 10 EUR in `channels` (none by default). */
    async function product(channels: string[] = []) {
      n++
      const { result } = await createProductsWorkflow(container).run({
        input: {
          products: [
            {
              title: `Guard test ${n}`,
              handle: `guard-test-${n}`,
              status: "draft",
              sales_channels: channels.map((id) => ({ id })),
              options: [{ title: "Size", values: ["M", "L"] }],
              variants: [
                {
                  title: "M",
                  sku: `GUARD-${n}-M`,
                  manage_inventory: false,
                  options: { Size: "M" },
                  prices: [{ currency_code: "eur", amount: 10 }],
                },
              ],
            },
          ],
        },
      })
      return result[0]
    }

    async function state(id: string) {
      const { data } = await query().graph({
        entity: "product",
        fields: ["id", "status", "sales_channels.id", "variants.id"],
        filters: { id },
      })
      const p = data[0] as any
      return p
        ? {
            status: p.status as string,
            channels: (p.sales_channels ?? []).map((c: any) => c.id).sort(),
            variants: (p.variants ?? []).length,
          }
        : null
    }

    async function keyChannels(key_id: string) {
      const { data } = await query().graph({
        entity: "api_key",
        fields: ["id", "sales_channels.id"],
        filters: { id: key_id },
      })
      return ((data[0] as any)?.sales_channels ?? []).map((c: any) => c.id)
    }

    /** What a shopper of the store sees for the handle. */
    async function shopperSees(handle: string) {
      const r = await api.get(
        `/store/products?handle=${handle}&region_id=${seed.region_ids.nl}&country_code=nl`,
        { ...ok, headers: { "x-publishable-api-key": storeKey } }
      )
      expect(r.status).toBe(200)
      return r.data.products.length > 0
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "store-channel-guard@example.test" })
      actors.user = {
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
      const secret = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "store channel guard agent key",
        type: "secret",
        created_by: user.id,
      })
      // B168-04: an unscoped secret key may not write products at all unless it
      // is allow-listed. List it so this spec still proves the store-channel
      // guard refuses even an allow-listed key.
      process.env.ADMIN_MONEY_API_KEY_IDS = secret.id
      actors["secret key"] = {
        headers: {
          authorization: `Basic ${Buffer.from(`${secret.token}:`).toString("base64")}`,
        },
      }
      const created = await storeSetup(container).createStore({
        name: "Guard test store",
        market: "nl",
        locales: ["nl-NL"],
        storefront_url: "https://guard.example.test",
        stock_location_id: seed.stock_location_id,
      })
      store = created.store as Store
      const keys = await container
        .resolve(Modules.API_KEY)
        .listApiKeys({ id: store.publishable_key_id })
      storeKey = keys[0].token
    })

    afterAll(() => {
      delete process.env.ADMIN_MONEY_API_KEY_IDS
    })

    describe.each(["secret key", "user"])("as a %s", (actor) => {
      const as = () => actors[actor]
      const post = (p: string, b: unknown) => api.post(p, b, { ...ok, ...as() })
      const refused = (r: { status: number; data: any }) =>
        expect([r.status, r.data?.code]).toEqual([403, MANAGED])

      it("cannot link an unlinked product to a store or create one in it (S-01 R1, R2)", async () => {
        const p = await product()

        // R1: channels and status in one product update.
        refused(
          await post(`/admin/products/${p.id}`, {
            sales_channels: [{ id: store.sales_channel_id }],
            status: "published",
          })
        )
        // R2: the sales channel's product route.
        refused(
          await post(
            `/admin/sales-channels/${store.sales_channel_id}/products`,
            {
              add: [p.id],
            }
          )
        )
        // Batch update and batch create.
        refused(
          await post("/admin/products/batch", {
            update: [
              { id: p.id, sales_channels: [{ id: store.sales_channel_id }] },
            ],
          })
        )
        refused(
          await post("/admin/products/batch", {
            create: [
              {
                title: "Guard batch",
                options: [{ title: "Size", values: ["M"] }],
                variants: [
                  {
                    title: "M",
                    options: { Size: "M" },
                    prices: [{ currency_code: "eur", amount: 10 }],
                  },
                ],
                sales_channels: [{ id: store.sales_channel_id }],
                status: "published",
              },
            ],
          })
        )
        // Create with the store channel.
        refused(
          await post("/admin/products", {
            title: "Guard create",
            status: "published",
            options: [{ title: "Size", values: ["M"] }],
            variants: [
              {
                title: "M",
                options: { Size: "M" },
                prices: [{ currency_code: "eur", amount: 10 }],
              },
            ],
            sales_channels: [{ id: store.sales_channel_id }],
          })
        )
        // Medusa's CSV import: start (both versions) and confirm.
        const csv = new FormData()
        csv.append(
          "file",
          new Blob(["Product Handle,Product Title\nx,y\n"], {
            type: "text/csv",
          }),
          "products.csv"
        )
        refused(await post("/admin/products/import", csv))
        refused(
          await post("/admin/products/imports", {
            file_key: "products.csv",
            originalname: "products.csv",
            extension: "csv",
            size: 10,
            mime_type: "text/csv",
          })
        )
        for (const v of ["import", "imports"])
          refused(await post(`/admin/products/${v}/txn_guard/confirm`, {}))

        expect(await state(p.id)).toEqual({
          status: "draft",
          channels: [],
          variants: 1,
        })
        expect(await shopperSees(p.handle)).toBe(false)
        const { data } = await query().graph({
          entity: "product",
          fields: ["id"],
          filters: { title: ["Guard batch", "Guard create"] },
        })
        expect(data).toHaveLength(0)
      })

      it("cannot change a store-linked product's status, channels or variants, nor delete it", async () => {
        // Linked in-process, as publication does.
        const p = await product()
        await linkProductsToSalesChannelWorkflow(container).run({
          input: { id: store.sales_channel_id, add: [p.id] },
        })
        const before = await state(p.id)
        expect(before?.channels).toEqual([store.sales_channel_id])

        for (const body of [
          { status: "published" },
          { sales_channels: [] },
          { sales_channels: [{ id: seed.sales_channel_id }] },
          {
            variants: [
              {
                title: "L",
                options: { Size: "L" },
                prices: [{ currency_code: "eur", amount: 10 }],
              },
            ],
          },
        ])
          refused(await post(`/admin/products/${p.id}`, body))
        refused(
          await post(`/admin/products/${p.id}/variants`, {
            title: "L",
            options: { Size: "L" },
            prices: [{ currency_code: "eur", amount: 10 }],
          })
        )
        refused(
          await post(`/admin/products/${p.id}/variants/batch`, {
            create: [
              {
                title: "L",
                options: { Size: "L" },
                prices: [{ currency_code: "eur", amount: 10 }],
              },
            ],
          })
        )
        refused(
          await post("/admin/products/batch", {
            update: [{ id: p.id, status: "published" }],
          })
        )
        refused(await post("/admin/products/batch", { delete: [p.id] }))
        refused(
          await post(
            `/admin/sales-channels/${store.sales_channel_id}/products`,
            {
              remove: [p.id],
            }
          )
        )
        refused(await api.delete(`/admin/products/${p.id}`, { ...ok, ...as() }))
        expect(await state(p.id)).toEqual(before)

        // Content edits stay open.
        const title = await post(`/admin/products/${p.id}`, {
          title: `Renamed by ${actor}`,
        })
        expect(title.status).toBe(200)
        expect(await state(p.id)).toEqual(before)
      })

      it("cannot change a store key's channels or give a key a store channel (S-04)", async () => {
        refused(
          await post(
            `/admin/api-keys/${store.publishable_key_id}/sales-channels`,
            {
              add: [seed.sales_channel_id],
            }
          )
        )
        refused(
          await post(
            `/admin/api-keys/${store.publishable_key_id}/sales-channels`,
            {
              remove: [store.sales_channel_id],
            }
          )
        )
        const other = await container.resolve(Modules.API_KEY).createApiKeys({
          title: `guard other key ${actor}`,
          type: "publishable",
          created_by: "",
        })
        refused(
          await post(`/admin/api-keys/${other.id}/sales-channels`, {
            add: [store.sales_channel_id],
          })
        )
        expect(await keyChannels(store.publishable_key_id)).toEqual([
          store.sales_channel_id,
        ])
        expect(await keyChannels(other.id)).toEqual([])

        // A non-store channel on a non-store key stays allowed.
        const allowed = await post(
          `/admin/api-keys/${other.id}/sales-channels`,
          {
            add: [seed.sales_channel_id],
          }
        )
        expect(allowed.status).toBe(200)
      })

      it("cannot run or complete Medusa workflows by hand (lead review)", async () => {
        refused(
          await post(
            "/admin/workflows-executions/link-products-to-sales-channel/run",
            { input: { id: store.sales_channel_id, add: ["prod_guard_x"] } }
          )
        )
        refused(
          await post(
            "/admin/workflows-executions/link-products-to-sales-channel/steps/success",
            { transaction_id: "t", step_id: "s", response: {} }
          )
        )
        refused(
          await post(
            "/admin/workflows-executions/link-products-to-sales-channel/steps/failure",
            { transaction_id: "t", step_id: "s", response: {} }
          )
        )
      })

      it("cannot change tax-inclusive price preferences (lead review)", async () => {
        const r = await post("/admin/price-preferences", {
          attribute: "currency_code",
          value: "eur",
          is_tax_inclusive: true,
        })
        expect(r.status).toBe(403)
        expect(r.data.code).toBe("price_preferences_managed")
      })

      it("keeps normal admin behaviour for products outside every store", async () => {
        const p = await product()
        const linked = await post(
          `/admin/sales-channels/${seed.sales_channel_id}/products`,
          { add: [p.id] }
        )
        expect(linked.status).toBe(200)
        const published = await post(`/admin/products/${p.id}`, {
          status: "published",
          sales_channels: [{ id: seed.sales_channel_id }],
        })
        expect(published.status).toBe(200)
        expect(await state(p.id)).toMatchObject({
          status: "published",
          channels: [seed.sales_channel_id],
        })
        // Still not in the store.
        expect(await shopperSees(p.handle)).toBe(false)
        const removed = await api.delete(`/admin/products/${p.id}`, {
          ...ok,
          ...as(),
        })
        expect(removed.status).toBe(200)
      })
    })
  },
})
