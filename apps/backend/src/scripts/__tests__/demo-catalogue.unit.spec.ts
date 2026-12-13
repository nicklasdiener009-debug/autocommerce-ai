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

  it("B137-05: every description is its own text: nl differs from de, no two products share one", () => {
    for (const p of DEMO_PRODUCTS)
      expect({
        handle: p.handle,
        same: p.nl.description === p.de.description,
      }).toEqual({ handle: p.handle, same: false })
    for (const lang of ["de", "nl"] as const) {
      const texts = DEMO_PRODUCTS.map((p) => p[lang].description.trim())
      expect(new Set(texts).size).toBe(texts.length)
    }
  })

  it("B137-05: handles are unique demo- handles and every product has nl and de titles", () => {
    const handles = DEMO_PRODUCTS.map((p) => p.handle)
    expect(new Set(handles).size).toBe(handles.length)
    for (const p of DEMO_PRODUCTS) {
      expect(p.handle).toMatch(/^demo-[a-z0-9-]+$/)
      expect(p.de.title.trim()).not.toBe("")
      expect(p.nl.title.trim()).not.toBe("")
    }
  })
})
