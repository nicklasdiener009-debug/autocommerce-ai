import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ProductSafety } from "@/components/ProductSafety"
import { de } from "@/i18n/de"
import { toProductView } from "@/lib/catalogue"
import { contactHref, gpsrRequired, readSafety } from "@/lib/product-safety"
import { mugProduct } from "./fixtures"

// B162-04b: GPSR Art. 19 (Regulation (EU) 2023/988) product safety info.
const maker = (country: string) => ({
  name: "Maker Ltd",
  address: "1 Example Road, City",
  contact: "safety@maker.example.test",
  country,
})
const SAFETY = {
  ac_safety: {
    manufacturer: maker("CN"),
    responsible_person: { ...maker("NL"), name: "EU Rep BV" },
    warnings: {
      "de-DE": "Nicht für Kinder unter 3 Jahren.",
      "nl-NL": "Niet voor kinderen onder 3 jaar.",
    },
  },
}

describe("readSafety", () => {
  it("reads complete safety info with warnings in the page locale", () => {
    const s = readSafety(SAFETY, "de")!
    expect(s.manufacturer.name).toBe("Maker Ltd")
    expect(s.responsiblePerson?.name).toBe("EU Rep BV")
    expect(s.warnings).toBe("Nicht für Kinder unter 3 Jahren.")
    expect(readSafety(SAFETY, "nl")!.warnings).toMatch(/Niet voor kinderen/)
  })
  it("treats incomplete or unsafe records as none", () => {
    expect(readSafety(null, "de")).toBeNull()
    expect(
      readSafety({ ac_safety: { manufacturer: maker("CN") } }, "de")
    ).toBeNull()
    expect(
      readSafety(
        { ac_safety: { manufacturer: { ...maker("DE"), name: "<x>" } } },
        "de"
      )
    ).toBeNull()
    expect(
      readSafety({ ac_safety: { manufacturer: maker("DE") } }, "de")
    ).not.toBeNull()
  })
  it("links e-mail and https contacts only", () => {
    expect(contactHref("a@b.de")).toBe("mailto:a@b.de")
    expect(contactHref("https://x.example/c")).toBe("https://x.example/c")
    expect(contactHref("javascript:alert(1)")).toBeNull()
  })
})

describe("GPSR gate on products", () => {
  it("hides a product without safety info unless STOREFRONT_GPSR_REQUIRED=0", () => {
    const bare = { ...mugProduct, metadata: {} }
    expect(gpsrRequired({})).toBe(true)
    expect(
      toProductView(bare, "de", { STOREFRONT_GPSR_REQUIRED: "0" })
    ).not.toBeNull()
    expect(toProductView(bare, "de", {})).toBeNull()
    expect(gpsrRequired({ STOREFRONT_GPSR_REQUIRED: "0" })).toBe(false)
    expect(
      toProductView(bare, "de", { STOREFRONT_GPSR_REQUIRED: "1" })
    ).toBeNull()
    const withSafety = { ...mugProduct, metadata: SAFETY }
    const view = toProductView(withSafety, "de", {
      STOREFRONT_GPSR_REQUIRED: "1",
    })
    expect(view?.safety?.manufacturer.country).toBe("CN")
    expect(view?.variants[0].sku).toBeTruthy()
  })
  it("renders manufacturer, EU responsible person, article number and warnings", () => {
    const view = toProductView({ ...mugProduct, metadata: SAFETY }, "de", {})!
    const html = renderToStaticMarkup(
      <ProductSafety
        safety={view.safety!}
        skus={view.variants.map((v) => v.sku)}
        text={de.product}
      />
    )
    for (const t of [
      "Produktsicherheit",
      "Maker Ltd",
      "1 Example Road, City",
      'href="mailto:safety@maker.example.test"',
      "Verantwortliche Person in der EU",
      "EU Rep BV",
      "Artikelnummer",
      view.variants[0].sku,
      "Nicht für Kinder unter 3 Jahren.",
    ])
      expect(html).toContain(t)
  })
})

describe("gpsrRequired in production (B170-04)", () => {
  it("ignores =0 when NODE_ENV is production", () => {
    expect(
      gpsrRequired({ NODE_ENV: "production", STOREFRONT_GPSR_REQUIRED: "0" })
    ).toBe(true)
    expect(
      gpsrRequired({ NODE_ENV: "test", STOREFRONT_GPSR_REQUIRED: "0" })
    ).toBe(false)
  })
})
