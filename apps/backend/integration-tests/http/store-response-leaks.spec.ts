import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"

/**
 * B125-02: Medusa's own store routes never hand out supplier data. A product
 * that the catalogue import wrote (external_id `<source>:<supplier id>`,
 * metadata.ac_import, variant metadata.ac_external_id) is read through every
 * store route and field selection a client can ask for; none of it appears,
 * while public metadata (brand) stays.
 */

applyTestEnv()
jest.setTimeout(240 * 1000)

const LEAK = /external_id|ac_import|ac_external_id|acme-feed|SUP-77/

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let productId = ""
    let variantId = ""
    const ok = { validateStatus: () => true }
    const headers = () => ({ "x-publishable-api-key": seed.publishable_key })
    const get = (p: string) => api.get(p, { ...ok, headers: headers() })

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: ["id", "variants.id"],
        filters: { handle: seed.product_handles[0] },
      })
      productId = (data[0] as any).id
      variantId = (data[0] as any).variants[0].id
      const products = container.resolve(Modules.PRODUCT) as any
      await products.updateProducts(productId, {
        external_id: "acme-feed:SUP-77",
        metadata: {
          ac_import: { source: "acme-feed", external_id: "SUP-77" },
          brand: "Lumo",
        },
      })
      await products.updateProductVariants(variantId, {
        metadata: { ac_external_id: "SUP-77-M" },
      })
    })

    const region = () => `region_id=${seed.region_ids.nl}&country_code=nl`
    const ask = encodeURIComponent(
      "+external_id,+metadata,*variants,+variants.metadata"
    )

    it.each([
      [
        "list, default fields",
        () => `/store/products?handle=${seed.product_handles[0]}&${region()}`,
      ],
      [
        "list, asked fields",
        () =>
          `/store/products?handle=${seed.product_handles[0]}&${region()}&fields=${ask}`,
      ],
      [
        "one, asked fields",
        () => `/store/products/${productId}?${region()}&fields=${ask}`,
      ],
      [
        "variants",
        () =>
          `/store/product-variants?id=${variantId}&${region()}&fields=${encodeURIComponent("+metadata,*product,+product.external_id,+product.metadata")}`,
      ],
    ])("products: %s", async (_name, url) => {
      const r = await get(url())
      // IR-W2-118 L4: a non-200 would make the leak check vacuous.
      expect(r.status).toBe(200)
      expect(JSON.stringify(r.data)).not.toMatch(LEAK)
    })

    it("keeps public metadata", async () => {
      const r = await get(
        `/store/products/${productId}?${region()}&fields=${encodeURIComponent("+metadata")}`
      )
      expect(r.status).toBe(200)
      expect(r.data.product.metadata.brand).toBe("Lumo")
      expect(r.data.product.metadata).not.toHaveProperty("ac_import")
    })

    it("cart line product and variant carry no supplier data", async () => {
      const created = await api.post(
        "/store/carts",
        {
          region_id: seed.region_ids.nl,
          items: [{ variant_id: variantId, quantity: 1 }],
        },
        { ...ok, headers: headers() }
      )
      expect(created.status).toBe(200)
      expect(JSON.stringify(created.data)).not.toMatch(LEAK)
      const id = created.data.cart.id
      const r = await get(
        `/store/carts/${id}?fields=${encodeURIComponent("*items,*items.product,*items.variant,+items.product.external_id,+items.product.metadata,+items.variant.metadata")}`
      )
      expect(r.status).toBe(200)
      expect(JSON.stringify(r.data)).not.toMatch(LEAK)
    })

    // IR-W2-211 High: the read cache stored the unfiltered body and replayed
    // it, so a repeat anonymous read leaked supplier ids.
    it("the same product read repeatedly, through the cache, never carries supplier data", async () => {
      const url = `/store/products?handle=${seed.product_handles[0]}&${region()}`
      const seen: string[] = []
      for (let i = 0; i < 3; i++) {
        const r = await get(url)
        expect(r.status).toBe(200)
        expect(JSON.stringify(r.data)).not.toMatch(LEAK)
        seen.push(String(r.headers["x-ac-cache"]))
      }
      // the later reads must really come from the cache, or this proves nothing
      expect(seen.slice(1)).toContain("hit")
    })

    it.each([
      ["upper case", (q: string) => `/STORE/products/${productId}?${q}`],
      ["mixed case", (q: string) => `/Store/Products/${productId}?${q}`],
      ["trailing slash", (q: string) => `/store/products/${productId}/?${q}`],
      ["double slash", (q: string) => `/store//products/${productId}?${q}`],
      ["encoded s", (q: string) => `/%73tore/products/${productId}?${q}`],
    ])("path variant %s is filtered or refused", async (_n, url) => {
      const r = await get(url(`${region()}&fields=${ask}`))
      expect(JSON.stringify(r.data ?? "")).not.toMatch(LEAK)
    })
  },
})
