import { describe, expect, it } from "vitest"
import type { ProductView } from "@/lib/catalogue"
import {
  alternatesFor,
  indexingEnabled,
  jsonLdString,
  productJsonLd,
  robotsFor,
  siteUrl,
} from "@/lib/seo"

const on = {
  STOREFRONT_PUBLIC_URL: "https://shop.example",
  STOREFRONT_INDEXING: "on",
}
const product: ProductView = {
  id: "p1",
  handle: "mug",
  title: "Mug </script><b>",
  subtitle: null,
  description: "A mug",
  images: ["/img/a.jpg"],
  options: [],
  fromPrice: null,
  available: true,
  variants: [
    {
      id: "v1",
      title: "",
      available: true,
      price: { amount: 19.9, currencyCode: "eur" },
      optionValues: {},
    },
    {
      id: "v2",
      title: "",
      available: false,
      price: { amount: 24, currencyCode: "eur" },
      optionValues: {},
    },
  ],
}

describe("seo", () => {
  it("is noindex by default and without a public URL", () => {
    expect(robotsFor({})).toEqual({ index: false, follow: false })
    expect(indexingEnabled({ STOREFRONT_INDEXING: "on" })).toBe(false)
    expect(robotsFor(on)).toEqual({ index: true, follow: true })
  })
  it("rejects non-http public URLs", () => {
    expect(siteUrl({ STOREFRONT_PUBLIC_URL: "javascript:alert(1)" })).toBeNull()
    expect(siteUrl({ STOREFRONT_PUBLIC_URL: "https://a.example/x/" })).toBe(
      "https://a.example"
    )
  })
  it("builds canonical and hreflang for nl and de", () => {
    expect(alternatesFor("de", "/products/mug", on)).toEqual({
      canonical: "/de/products/mug",
      languages: {
        "nl-NL": "/nl/products/mug",
        "de-DE": "/de/products/mug",
        "x-default": "/nl/products/mug",
      },
    })
    expect(alternatesFor("nl", "", on)?.canonical).toBe("/nl")
    expect(alternatesFor("nl", "", {})).toBeUndefined()
  })
  it("emits product JSON-LD with price and availability, escaped", () => {
    const ld = productJsonLd(product, "nl", on) as {
      offers: Record<string, string>[]
      image: string[]
    }
    expect(ld.offers[0]).toMatchObject({
      price: "19.90",
      priceCurrency: "EUR",
      availability: "https://schema.org/InStock",
    })
    expect(ld.offers[1].availability).toBe("https://schema.org/OutOfStock")
    expect(ld.image).toEqual(["https://shop.example/img/a.jpg"])
    expect(jsonLdString(ld)).not.toContain("</script>")
    expect(productJsonLd(product, "nl", {})).toBeNull()
  })
})
