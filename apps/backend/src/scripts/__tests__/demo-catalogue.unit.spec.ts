import { DEMO_PRODUCTS } from "../demo-catalogue"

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
