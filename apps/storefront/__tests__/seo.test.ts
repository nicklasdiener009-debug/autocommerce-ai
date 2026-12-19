import { describe, expect, it } from "vitest"
import { toProductView } from "@/lib/catalogue"
import {
  alternatesFor,
  breadcrumbJsonLd,
  indexingEnabled,
  jsonLdString,
  organizationJsonLd,
  productJsonLd,
  publicRobots,
  robotsFor,
  siteUrl,
  sitemapFor,
} from "@/lib/seo"
import { mugProduct } from "./fixtures"

const on = {
  STOREFRONT_SITE_URL: "https://shop.example/",
  STOREFRONT_INDEXING: "1",
}

describe("site url and indexing switch", () => {
  it("accepts https origins only (http on localhost) and strips paths", () => {
    expect(siteUrl(on)).toBe("https://shop.example")
    expect(siteUrl({ STOREFRONT_SITE_URL: "http://shop.example" })).toBeNull()
    expect(siteUrl({ STOREFRONT_SITE_URL: "http://localhost:8000" })).toBe(
      "http://localhost:8000"
    )
    expect(
      siteUrl({ STOREFRONT_SITE_URL: "https://u:p@shop.example" })
    ).toBeNull()
    expect(siteUrl({ STOREFRONT_SITE_URL: "not a url" })).toBeNull()
    expect(siteUrl({})).toBeNull()
  })

  it("is noindex by default and needs both settings", () => {
    expect(indexingEnabled({})).toBe(false)
    expect(indexingEnabled({ STOREFRONT_INDEXING: "1" })).toBe(false)
    expect(indexingEnabled({ STOREFRONT_SITE_URL: "https://a.example" })).toBe(
      false
    )
    expect(indexingEnabled(on)).toBe(true)
    expect(publicRobots({})).toEqual({ index: false, follow: false })
    expect(publicRobots(on)).toEqual({ index: true, follow: true })
  })
})

describe("staging is never indexable", () => {
  it("stays noindex, empty sitemap and disallow-all even with the switch on", () => {
    for (const label of ["staging", "Staging", "test", "development"]) {
      const env = { ...on, AC_ENVIRONMENT: label }
      expect(indexingEnabled(env)).toBe(false)
      expect(publicRobots(env)).toEqual({ index: false, follow: false })
      expect(robotsFor(env)).toEqual({
        rules: { userAgent: "*", disallow: "/" },
      })
      expect(sitemapFor({ nl: [{ handle: "a" }], de: [] }, env)).toEqual([])
    }
    expect(indexingEnabled({ ...on, AC_ENVIRONMENT: "production" })).toBe(true)
  })

  it("switch off: noindex in every state, switch value other than 1 is off", () => {
    for (const v of [undefined, "", "0", "on", "true"]) {
      expect(indexingEnabled({ ...on, STOREFRONT_INDEXING: v })).toBe(false)
    }
  })
})

describe("robots.txt", () => {
  it("disallows everything while indexing is off", () => {
    expect(robotsFor({})).toEqual({
      rules: { userAgent: "*", disallow: "/" },
    })
  })

  it("blocks cart, checkout, order and account per locale and lists the sitemap", () => {
    const r = robotsFor(on)
    const rules = r.rules as { disallow: string[] }
    for (const l of ["nl", "de"])
      for (const p of ["cart", "checkout", "order", "account"])
        expect(rules.disallow).toContain(`/${l}/${p}`)
    expect(r.sitemap).toBe("https://shop.example/sitemap.xml")
  })
})

describe("canonical and hreflang", () => {
  it("emits both languages and x-default when both locales exist", () => {
    expect(
      alternatesFor("nl", { nl: "/nl/products/a", de: "/de/products/a" }, on)
    ).toEqual({
      canonical: "https://shop.example/nl/products/a",
      languages: {
        "nl-NL": "https://shop.example/nl/products/a",
        "de-DE": "https://shop.example/de/products/a",
        "x-default": "https://shop.example/",
      },
    })
  })

  it("omits an alternate for a locale without the page, and x-default alone", () => {
    const a = alternatesFor("de", { de: "/de/products/a" }, on)
    expect(a?.languages).toEqual({
      "de-DE": "https://shop.example/de/products/a",
    })
  })

  it("emits nothing without a site url", () => {
    expect(alternatesFor("nl", { nl: "/nl" }, {})).toBeUndefined()
  })
})

describe("sitemap", () => {
  it("is empty while indexing is off", () => {
    expect(sitemapFor({ nl: [{ handle: "a" }], de: [] }, {})).toEqual([])
  })

  it("lists homepages and products per locale with alternates only where both exist", () => {
    const entries = sitemapFor(
      { nl: [{ handle: "a" }, { handle: "b" }], de: [{ handle: "a" }] },
      on
    )
    const urls = entries.map((e) => e.url).filter((u) => !u.includes("/legal/"))
    expect(urls).toEqual([
      "https://shop.example/nl",
      "https://shop.example/de",
      "https://shop.example/nl/products/a",
      "https://shop.example/de/products/a",
      "https://shop.example/nl/products/b",
    ])
    expect(entries[2].alternates?.languages["de-DE"]).toBe(
      "https://shop.example/de/products/a"
    )
    expect(entries[4].alternates).toBeUndefined()
    const all = entries.map((e) => e.url)
    for (const l of ["nl", "de"])
      for (const p of ["imprint", "terms", "shipping", "cookies"])
        expect(all).toContain(`https://shop.example/${l}/legal/${p}`)
    expect(urls.some((u) => /cart|checkout|order|account/.test(u))).toBe(false)
  })
})

describe("structured data", () => {
  const view = toProductView(mugProduct)!

  it("builds a schema.org Product with the store's own price and currency", () => {
    const ld = productJsonLd(view, "nl", on) as Record<string, unknown>
    expect(ld["@context"]).toBe("https://schema.org")
    expect(ld["@type"]).toBe("Product")
    expect(ld.name).toBe("Mok")
    expect(ld.url).toBe("https://shop.example/nl/products/demo-mug")
    expect(ld.offers).toMatchObject({
      "@type": "Offer",
      price: "12.50",
      priceCurrency: "EUR",
      availability: "https://schema.org/InStock",
    })
    expect((ld.image as string[]).every((i) => i.startsWith("http"))).toBe(true)
  })

  it("marks out-of-stock and builds an aggregate for several variants", () => {
    const v2 = {
      ...view,
      variants: [
        { ...view.variants[0], available: false },
        {
          ...view.variants[0],
          id: "v2",
          available: true,
          price: { amount: 9, currencyCode: "eur" },
        },
      ],
    }
    const ld = productJsonLd(v2, "de", on) as {
      offers: Record<string, unknown>
    }
    expect(ld.offers["@type"]).toBe("AggregateOffer")
    expect(ld.offers.lowPrice).toBe("9.00")
    expect(ld.offers.offerCount).toBe(2)
  })

  it("returns null without a site url or without any price", () => {
    expect(productJsonLd(view, "nl", {})).toBeNull()
    expect(
      productJsonLd(
        { ...view, variants: [{ ...view.variants[0], price: null }] },
        "nl",
        on
      )
    ).toBeNull()
  })

  it("builds a two-level breadcrumb", () => {
    const ld = breadcrumbJsonLd("de", "Shop", view, on) as {
      itemListElement: { position: number; item: string }[]
    }
    expect(ld.itemListElement.map((i) => i.item)).toEqual([
      "https://shop.example/de",
      "https://shop.example/de/products/demo-mug",
    ])
  })

  it("escapes < so product text cannot close the script tag", () => {
    const out = jsonLdString({ name: "</script><script>alert(1)" })
    expect(out).not.toContain("<")
    expect(JSON.parse(out).name).toBe("</script><script>alert(1)")
  })
})

describe("structured data respects the indexing switch", () => {
  const view = toProductView(mugProduct)!
  const urlOnly = { STOREFRONT_SITE_URL: "https://shop.example" }

  it("emits no JSON-LD while STOREFRONT_INDEXING is off", () => {
    expect(productJsonLd(view, "nl", urlOnly)).toBeNull()
    expect(breadcrumbJsonLd("nl", "Shop", view, urlOnly)).toBeNull()
    expect(organizationJsonLd("nl", "Shop", urlOnly)).toBeNull()
  })

  it("builds an Organization per locale and never shows a discount", () => {
    expect(organizationJsonLd("de", "Shop", on)).toEqual({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "Shop",
      url: "https://shop.example/de",
    })
    const text = JSON.stringify(productJsonLd(view, "nl", on))
    expect(text).not.toMatch(/priceValidUntil|highPrice|discount|listPrice/i)
  })
})
