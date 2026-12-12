import { afterEach, describe, expect, it, vi } from "vitest"
import type { ProductView } from "@/lib/catalogue"
import {
  alternatesFor,
  indexingEnabled,
  jsonLdString,
  organizationJsonLd,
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

// B130-04: one launch switch; off must look exactly like today's staging.
const staging = { STOREFRONT_PUBLIC_URL: "https://shop.example" }

describe("seo launch switch (B130-04)", () => {
  it("off with a public URL: noindex, no canonical/hreflang, no JSON-LD", () => {
    for (const env of [
      staging,
      { ...staging, STOREFRONT_INDEXING: "true" },
      {},
    ]) {
      expect(robotsFor(env)).toEqual({ index: false, follow: false })
      expect(alternatesFor("nl", "/products/mug", env)).toBeUndefined()
      expect(productJsonLd(product, "nl", env)).toBeNull()
      expect(organizationJsonLd("Shop", env)).toBeNull()
    }
  })

  it("on: Organization JSON-LD on home with the store origin", () => {
    expect(organizationJsonLd("AutoCommerce Demo", on)).toEqual({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "AutoCommerce Demo",
      url: "https://shop.example",
    })
  })

  it("escapes line separators in JSON-LD", () => {
    const s = jsonLdString({ name: "a\u2028b\u2029c" })
    expect(s).not.toMatch(/[\u2028\u2029]/)
    expect(JSON.parse(s).name).toBe("a\u2028b\u2029c")
  })

  it.each(["nl", "de"] as const)("%s product tags snapshot", (locale) => {
    expect({
      alternates: alternatesFor(locale, "/products/mug", on),
      jsonLd: jsonLdString(productJsonLd(product, locale, on)!),
    }).toMatchSnapshot()
  })
})

vi.mock("@/lib/store", () => ({
  listProducts: vi.fn(async () => []),
}))

describe("robots.txt and sitemap follow the switch (B130-04)", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("off: disallow all, empty sitemap", async () => {
    vi.stubEnv("STOREFRONT_PUBLIC_URL", "https://shop.example")
    vi.stubEnv("STOREFRONT_INDEXING", "")
    const robots = (await import("@/app/robots")).default
    const sitemap = (await import("@/app/sitemap")).default
    expect(robots()).toEqual({ rules: { userAgent: "*", disallow: "/" } })
    expect(await sitemap()).toEqual([])
  })

  it("on: allow with private paths blocked, sitemap lists both locales", async () => {
    vi.stubEnv("STOREFRONT_PUBLIC_URL", "https://shop.example")
    vi.stubEnv("STOREFRONT_INDEXING", "on")
    const robots = (await import("@/app/robots")).default
    const sitemap = (await import("@/app/sitemap")).default
    expect(robots()).toMatchObject({
      rules: { allow: "/", disallow: expect.arrayContaining(["/*/checkout"]) },
      sitemap: "https://shop.example/sitemap.xml",
    })
    expect((await sitemap()).map((e) => e.url)).toEqual([
      "https://shop.example/nl",
      "https://shop.example/de",
    ])
  })
})
