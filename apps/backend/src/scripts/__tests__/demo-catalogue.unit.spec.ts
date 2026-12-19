import { DEMO_PRODUCTS } from "../demo-catalogue"
import { STORE2_HANDLES, store2PriceMinor } from "../seed-demo"

describe("demo catalogue copy (B119-06)", () => {
  it("every product has a DE and NL description of at least 60 characters", () => {
    for (const p of DEMO_PRODUCTS)
      for (const lang of ["de", "nl"] as const)
        expect({
          handle: p.handle,
          lang,
          ok: p[lang].description.length >= 60,
        }).toEqual({ handle: p.handle, lang, ok: true })
  })
})

describe("second demo store prices (B185-10, G10)", () => {
  it("never exceed the first store's price, so the demo channel can sell every product", () => {
    for (const handle of STORE2_HANDLES) {
      const p = DEMO_PRODUCTS.find((d) => d.handle === handle)!
      for (const v of p.variants)
        expect({
          sku: v.sku,
          ok: store2PriceMinor(v.price) <= Math.round(v.price * 100),
          differs: store2PriceMinor(v.price) !== Math.round(v.price * 100),
        }).toEqual({ sku: v.sku, ok: true, differs: true })
    }
  })
})
