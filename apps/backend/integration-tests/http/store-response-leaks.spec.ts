import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../helpers"
import { GPSR_SAFETY } from "../fixtures/gpsr"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"

/**
 * B125-02: Medusa's own store routes never hand out supplier data. A product
 * that the catalogue import wrote (external_id `<source>:<supplier id>`,
 * metadata.ac_import, variant metadata.ac_external_id) is read through every
 * store route and field selection a client can ask for; none of it appears,
 * while public metadata (brand) stays. The one ac_* key a shopper gets is
 * `product.metadata.ac_safety` on the product routes (IR-290 H1): the GPSR
 * data the storefront must show.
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
          ac_safety: GPSR_SAFETY,
          ac_cost: 3,
        },
      })
      await products.updateProductVariants(variantId, {
        metadata: { ac_external_id: "SUP-77-M", ac_safety: GPSR_SAFETY },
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

    /** Paths of every `ac_*` key in a body, array positions as `[]`. */
    const acPaths = (v: unknown, at = ""): string[] => {
      if (v === null || typeof v !== "object") return []
      if (Array.isArray(v)) return v.flatMap((x) => acPaths(x, `${at}[]`))
      return Object.entries(v).flatMap(([k, x]) => [
        ...(/^ac_/i.test(k) ? [`${at}.${k}`] : []),
        ...acPaths(x, `${at}.${k}`),
      ])
    }

    it("the product routes expose product.metadata.ac_safety and no other ac_* key (IR-290 H1)", async () => {
      const list = `/store/products?handle=${seed.product_handles[0]}&${region()}&fields=${ask}`
      // twice: the second answer is the read cache's replay
      for (let i = 0; i < 2; i++) {
        const r = await get(list)
        expect(r.status).toBe(200)
        expect(r.data.products).toHaveLength(1)
        expect(r.data.products[0].metadata).toEqual({
          demo: true,
          brand: "Lumo",
          ac_safety: GPSR_SAFETY,
        })
        expect(r.data.products[0].variants.length).toBeGreaterThan(0)
        expect(acPaths(r.data)).toEqual([".products[].metadata.ac_safety"])
      }
      const one = await get(
        `/store/products/${productId}?${region()}&fields=${ask}`
      )
      expect(one.status).toBe(200)
      expect(one.data.product.metadata.ac_safety).toEqual(GPSR_SAFETY)
      expect(acPaths(one.data)).toEqual([".product.metadata.ac_safety"])
    })

    it("variant and cart responses expose no ac_* key, ac_safety included (IR-290 H1)", async () => {
      const variants = await get(
        `/store/product-variants?id=${variantId}&${region()}&fields=${encodeURIComponent("id,metadata,product.id,+product.metadata")}`
      )
      expect(variants.status).toBe(200)
      // present and emptied: both its keys are ac_* (Medusa itself refuses
      // product.metadata on this route)
      expect(variants.data.variants[0].metadata).toEqual({})
      expect(acPaths(variants.data)).toEqual([])
      const created = await api.post(
        "/store/carts",
        {
          region_id: seed.region_ids.nl,
          items: [{ variant_id: variantId, quantity: 1 }],
        },
        { ...ok, headers: headers() }
      )
      expect(created.status).toBe(200)
      expect(acPaths(created.data)).toEqual([])
      const cart = await get(
        `/store/carts/${created.data.cart.id}?fields=${encodeURIComponent("*items,*items.product,*items.variant,+items.product.metadata,+items.variant.metadata")}`
      )
      expect(cart.status).toBe(200)
      expect(cart.data.cart.items[0].product.metadata.brand).toBe("Lumo")
      expect(acPaths(cart.data)).toEqual([])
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
