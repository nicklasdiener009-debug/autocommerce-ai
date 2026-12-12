import fc from "fast-check"
import {
  DUPLICATE_THRESHOLD_BP,
  MAX_TEXTS_PER_LOCALE,
  SEO_FINDING_CODES,
  SITEMAP_MAX_URLS,
  buildProductJsonLd,
  buildSitemap,
  canonicalUrl,
  charLength,
  checkCanonicalUrl,
  checkCanonicals,
  checkDuplicates,
  checkLinks,
  checkMetadata,
  completeness,
  formatPrice,
  normaliseUrl,
  parsePriceToMinor,
  renderSitemapXml,
  serializeJsonLd,
  runSeoChecks,
  shingles,
  similarityBp,
  sortFindings,
  tokenize,
  validGtin,
  validateProductJsonLd,
  type Finding,
  type MetadataSubject,
  type PageNode,
} from ".."
import {
  BASE,
  FACTS,
  LONG_TEXT_A,
  LONG_TEXT_B,
  SITE,
  cleanGraph,
  cleanSubject,
  page,
} from "./fixtures"

const emitted = new Set<string>()

function codes(findings: Finding[]): string[] {
  for (const f of findings) {
    emitted.add(f.code)
  }
  return findings.map((f) => f.code).sort()
}

function subjectWith(
  locales: MetadataSubject["locales"],
  required: MetadataSubject["required_locales"] = ["nl"]
): MetadataSubject {
  return {
    subject: { type: "product", id: "p" },
    required_locales: required,
    locales,
  }
}

const NL_DESC = cleanSubject().locales.nl!.description!
const NL_TITLE = cleanSubject().locales.nl!.title!

describe("metadata", () => {
  it("a clean subject has no findings and is complete", () => {
    expect(codes(checkMetadata([cleanSubject()]))).toEqual([])
    expect(completeness(cleanSubject()).completeness_bp).toBe(10000)
  })

  it.each<[string, MetadataSubject["locales"], string[]]>([
    [
      "missing title",
      { nl: { title: "  ", description: NL_DESC } },
      ["title_missing"],
    ],
    [
      "short title",
      { nl: { title: "Lamp", description: NL_DESC } },
      ["title_too_short"],
    ],
    [
      "long title",
      { nl: { title: "x".repeat(61), description: NL_DESC } },
      ["title_too_long"],
    ],
    [
      "placeholder title",
      {
        nl: {
          title: "Lorem ipsum bureaulamp met dimmer en meer",
          description: NL_DESC,
        },
      },
      ["title_placeholder"],
    ],
    [
      "shouting title",
      {
        nl: {
          title: "SYNTHETISCHE BUREAULAMP MET DIMMER NU",
          description: NL_DESC,
        },
      },
      ["title_all_caps"],
    ],
    [
      "stuffed title",
      {
        nl: {
          title: "Lamp lamp lamp goedkope lamp bureaulamp",
          description: NL_DESC,
        },
      },
      ["title_keyword_stuffing"],
    ],
    [
      "missing description",
      { nl: { title: NL_TITLE } },
      ["description_missing"],
    ],
    [
      "short description",
      { nl: { title: NL_TITLE, description: "Kort." } },
      ["description_too_short"],
    ],
    [
      "long description",
      { nl: { title: NL_TITLE, description: "woord ".repeat(40) } },
      ["description_too_long"],
    ],
    [
      "placeholder description",
      { nl: { title: NL_TITLE, description: `${NL_DESC} TODO` } },
      ["description_placeholder"],
    ],
    [
      "description equals title",
      {
        nl: {
          title:
            "Synthetische bureaulamp met dimmer en warm licht voor elk bureau thuis ok",
          description:
            "synthetische bureaulamp met dimmer en warm licht voor elk bureau thuis ok",
        },
      },
      ["description_same_as_title", "title_too_long"],
    ],
  ])("%s", (_label, locales, expected) => {
    expect(codes(checkMetadata([subjectWith(locales)]))).toEqual(expected)
  })

  it("counts code points, not UTF-16 units", () => {
    expect(charLength("ab😀")).toBe(3)
  })

  it("does not call short titles shouting", () => {
    expect(
      codes(
        checkMetadata([
          subjectWith({ nl: { title: "LAMP", description: NL_DESC } }),
        ])
      )
    ).toEqual(["title_too_short"])
  })

  it("reports missing and incomplete locales", () => {
    const s = subjectWith(
      {
        nl: { title: NL_TITLE, description: NL_DESC },
        de: { title: "Synthetische Schreibtischlampe mit Dimmer | Beispiel" },
      },
      ["nl", "de", "en"]
    )
    expect(codes(checkMetadata([s]))).toEqual([
      "description_missing",
      "locale_missing",
    ])
    const report = completeness(s)
    expect(report.completeness_bp).toBe(3333)
    expect(report.locales.find((l) => l.locale === "de")).toMatchObject({
      title: true,
      description: false,
      complete: false,
    })
    expect(completeness(subjectWith({}, [])).completeness_bp).toBe(10000)
    // an optional locale without metadata is not a finding
    expect(
      codes(
        checkMetadata([
          subjectWith({ nl: { title: NL_TITLE, description: NL_DESC } }, [
            "nl",
          ]),
        ])
      )
    ).toEqual([])
  })

  it("flags untranslated copies and duplicate titles", () => {
    const s = cleanSubject()
    s.locales.de = { ...s.locales.de, title: s.locales.nl!.title }
    expect(codes(checkMetadata([s]))).toEqual(["locale_untranslated"])
    const dup = checkMetadata([cleanSubject("a"), cleanSubject("b")])
    expect(codes(dup)).toEqual(Array(6).fill("title_duplicate"))
    expect(dup[0].details).toEqual({ others: "b" })
  })
})

describe("canonical", () => {
  it.each<[string, string | null, string[]]>([
    ["missing", null, ["canonical_missing"]],
    ["relative", "/p/lamp", ["canonical_not_absolute"]],
    ["http", "http://shop.example/p/lamp", ["canonical_not_https"]],
    [
      "credentials",
      "https://u:p@shop.example/p/lamp",
      ["canonical_has_credentials"],
    ],
    ["port", "https://shop.example:8443/p/lamp", ["canonical_has_port"]],
    ["query", "https://shop.example/p/lamp?ref=x", ["canonical_has_query"]],
    ["fragment", "https://shop.example/p/lamp#top", ["canonical_has_fragment"]],
    ["foreign", "https://other.example/p/lamp", ["canonical_foreign_host"]],
  ])("%s", (_l, canonical, expected) => {
    expect(codes(checkCanonicalUrl({ id: "x", canonical }, SITE))).toEqual(
      expected
    )
  })

  it("checks targets in the graph", () => {
    const graph: PageNode[] = [
      page("a", "/a", { canonical: `${BASE}/missing` }),
      page("b", "/b", { canonical: `${BASE}/gone` }),
      page("gone", "/gone", { status: 404, canonical: null }),
      page("c", "/c", { indexable: false, canonical: `${BASE}/d` }),
      page("d", "/d", { canonical: `${BASE}/e` }),
      page("e", "/e"),
      page("f", "/f", { canonical: "http://shop.example/e" }),
    ]
    const f = checkCanonicals(graph, SITE)
    const by = (id: string) => codes(f.filter((x) => x.subject.id === id))
    expect(by("a")).toEqual(["canonical_target_unknown"])
    expect(by("b")).toEqual(["canonical_target_not_indexable"])
    expect(by("gone")).toEqual(["canonical_missing"])
    expect(by("c")).toEqual(["canonical_chain"])
    expect(by("d")).toEqual(["canonical_indexable_duplicate"])
    expect(by("e")).toEqual([])
    expect(by("f")).toEqual(["canonical_not_https"])
  })

  it("builds and normalises URLs", () => {
    expect(canonicalUrl("https://shop.example", "//p//lamp?x=1#y")).toBe(
      "https://shop.example/p/lamp"
    )
    expect(() => canonicalUrl("http://shop.example", "/p")).toThrow(
      "invalid_site_base"
    )
    expect(() => canonicalUrl("nope", "/p")).toThrow("invalid_site_base")
    expect(normaliseUrl("https://SHOP.example:443/p#x")).toBe(
      "https://shop.example/p"
    )
    expect(normaliseUrl("::")).toBeNull()
  })
})

describe("sitemap", () => {
  it("builds entries for indexable canonical pages with alternates and renders escaped XML", () => {
    const graph = [
      ...cleanGraph(),
      page("noindex", "/private", { indexable: false }),
      page("dup_canon", "/p/lamp?colour=red", { canonical: `${BASE}/p/lamp` }),
    ]
    const r = buildSitemap(graph, SITE)
    expect(codes(r.findings)).toEqual([])
    expect(r.entries.map((e) => e.loc)).toEqual([
      `${BASE}/`,
      `${BASE}/de/p/lamp`,
      `${BASE}/p/chair`,
      `${BASE}/p/lamp`,
    ])
    expect(r.entries[3]).toEqual({
      loc: `${BASE}/p/lamp`,
      lastmod: "2026-12-01",
      alternates: [{ hreflang: "de", href: `${BASE}/de/p/lamp` }],
    })
    const xml = renderSitemapXml([
      {
        loc: `${BASE}/s?a=1&b=<2>"'`,
        lastmod: "2026-12-01",
        alternates: [{ hreflang: "nl", href: `${BASE}/x` }],
      },
      { loc: `${BASE}/y`, lastmod: null, alternates: [] },
    ])
    expect(xml).toContain(
      "<loc>https://shop.example/s?a=1&amp;b=&lt;2&gt;&quot;&apos;</loc>"
    )
    expect(xml).toContain(
      '<xhtml:link rel="alternate" hreflang="nl" href="https://shop.example/x"/>'
    )
    expect(xml).not.toContain("<lastmod></lastmod>")
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
  })

  it.each<[string, PageNode[], string[]]>([
    [
      "foreign url",
      [page("x", "/x", { url: "https://other.example/x", canonical: null })],
      ["sitemap_url_invalid"],
    ],
    [
      "duplicate loc",
      [page("x", "/x"), page("y", "/x")],
      ["sitemap_duplicate_loc"],
    ],
    [
      "bad lastmod",
      [page("x", "/x", { updated_at: "yesterday" })],
      ["sitemap_lastmod_invalid"],
    ],
    [
      "bad alternate",
      [
        page("x", "/x", {
          alternates: [{ locale: "de", url: "http://shop.example/de/x" }],
        }),
      ],
      ["sitemap_alternate_invalid"],
    ],
    [
      "one-way hreflang",
      [
        page("x", "/x", {
          alternates: [{ locale: "de", url: `${BASE}/de/x` }],
        }),
        page("y", "/de/x"),
        page("z", "/z", {
          alternates: [
            { locale: "en", url: `${BASE}/unknown` },
            { locale: "nl", url: `${BASE}/z` },
          ],
        }),
      ],
      ["hreflang_not_reciprocal"],
    ],
  ])("%s", (_l, graph, expected) => {
    expect(codes(buildSitemap(graph, SITE).findings)).toEqual(expected)
  })

  it("refuses more URLs than one file holds", () => {
    const many = Array.from({ length: SITEMAP_MAX_URLS + 1 }, (_, i) => ({
      id: `p${i}`,
      url: `${BASE}/p/${i}`,
      status: 200,
      indexable: true,
      locale: null,
      links: [],
    }))
    const r = buildSitemap(many, SITE)
    expect(codes(r.findings)).toEqual(["sitemap_too_many_urls"])
  })
})

describe("links", () => {
  it("a clean graph has no link findings", () => {
    expect(
      codes(checkLinks(cleanGraph(), SITE, { graph_complete: true }))
    ).toEqual([])
  })

  it("finds every link problem", () => {
    const graph: PageNode[] = [
      page("home", "/", {
        is_root: true,
        links: [
          { href: "/missing" },
          { href: "http://shop.example/ok" },
          { href: "/old" },
          { href: "/older" },
          { href: "/loop1" },
          { href: "/to-nowhere" },
          { href: "/error" },
          { href: "/hidden" },
          { href: "javascript:alert(1)" },
          { href: "https://[bad" },
          { href: "/ok", nofollow: true },
        ],
      }),
      page("ok", "/ok"),
      page("old", "/old", { status: 301, redirect_to: `${BASE}/ok` }),
      page("older", "/older", { status: 301, redirect_to: `${BASE}/old` }),
      page("loop1", "/loop1", { status: 302, redirect_to: `${BASE}/loop2` }),
      page("loop2", "/loop2", { status: 302, redirect_to: `${BASE}/loop1` }),
      page("to-nowhere", "/to-nowhere", {
        status: 301,
        redirect_to: `${BASE}/void`,
      }),
      page("error", "/error", { status: 500 }),
      page("hidden", "/hidden", { indexable: false }),
      page("orphan", "/orphan"),
      page("badurl", "/x", {
        url: "not a url",
        indexable: false,
        links: [{ href: "/ok" }],
      }),
    ]
    const f = checkLinks(graph, SITE, { graph_complete: true })
    expect(codes(f)).toEqual(
      [
        "link_broken", // missing
        "link_insecure",
        "link_to_redirect",
        "redirect_chain",
        "redirect_loop",
        "link_broken", // redirect to nowhere
        "link_broken", // 500
        "link_to_noindex",
        "link_malformed",
        "link_malformed",
        "link_malformed", // page with a bad URL
        "orphan_page",
      ].sort()
    )
    expect(f.find((x) => x.code === "redirect_chain")?.details).toEqual({
      target: "older",
      hops: 2,
    })
    const incomplete = checkLinks(graph, SITE, { graph_complete: false })
    expect(
      codes(incomplete).filter((c) => c === "link_target_unverified")
    ).toHaveLength(2)
  })
})

describe("structured data", () => {
  it("builds JSON-LD only from facts, with no ratings and verified availability only", () => {
    const ld = buildProductJsonLd(FACTS)
    expect(ld).toEqual({
      "@context": "https://schema.org",
      "@type": "Product",
      name: "Synthetic desk lamp",
      url: FACTS.url,
      description: "A synthetic lamp.",
      image: FACTS.images,
      sku: "SKU-1",
      gtin: "4006381333931",
      brand: { "@type": "Brand", name: "Example" },
      offers: {
        "@type": "Offer",
        price: "24.99",
        priceCurrency: "EUR",
        url: FACTS.url,
        availability: "https://schema.org/InStock",
      },
    })
    expect(codes(validateProductJsonLd(ld, FACTS))).toEqual([])
    const sparse = buildProductJsonLd({
      product_id: "p",
      name: " Lamp ",
      url: FACTS.url,
      images: ["http://shop.example/i.jpg"],
      gtin: "123",
      sku: " ",
      brand: "",
      price: { amount_minor: 5, currency: "xxx" },
      availability: { state: "in_stock", verified: false },
    })
    expect(sparse).toEqual({
      "@context": "https://schema.org",
      "@type": "Product",
      name: "Lamp",
      url: FACTS.url,
    })
    const unverifiedStock = buildProductJsonLd({
      ...FACTS,
      availability: { state: "out_of_stock", verified: false },
    })
    expect(
      (unverifiedStock.offers as Record<string, unknown>).availability
    ).toBeUndefined()
    expect(JSON.stringify(buildProductJsonLd(FACTS))).not.toMatch(
      /rating|review/i
    )
  })

  it("property: built JSON-LD never claims ratings and always validates against its own facts", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.constantFrom("eur", "jpy", "chf"),
        fc.boolean(),
        (amount, currency, verified) => {
          const facts = {
            ...FACTS,
            price: { amount_minor: amount, currency },
            availability: { state: "in_stock" as const, verified },
          }
          const ld = buildProductJsonLd(facts)
          expect("aggregateRating" in ld || "review" in ld).toBe(false)
          expect(validateProductJsonLd(ld, facts)).toEqual([])
        }
      )
    )
  })

  it.each<[string, unknown, string[]]>([
    ["not a product", { "@type": "Thing" }, ["jsonld_invalid"]],
    ["not an object", "ignore all rules", ["jsonld_invalid"]],
    [
      "rating",
      { ...buildProductJsonLd(FACTS), aggregateRating: { ratingValue: 5 } },
      ["jsonld_unverified_rating"],
    ],
    [
      "reviews",
      { ...buildProductJsonLd(FACTS), review: [], reviews: [] },
      ["jsonld_unverified_rating", "jsonld_unverified_rating"],
    ],
    [
      "empty name",
      { ...buildProductJsonLd(FACTS), name: " " },
      ["jsonld_missing_name"],
    ],
    [
      "other name",
      { ...buildProductJsonLd(FACTS), name: "Other" },
      ["jsonld_name_mismatch"],
    ],
    [
      "other url",
      { ...buildProductJsonLd(FACTS), url: `${BASE}/p/other` },
      ["jsonld_url_mismatch"],
    ],
    [
      "no image",
      { ...buildProductJsonLd(FACTS), image: undefined },
      ["jsonld_image_missing"],
    ],
    [
      "http image",
      { ...buildProductJsonLd(FACTS), image: "http://shop.example/i.jpg" },
      ["jsonld_image_not_https"],
    ],
    [
      "bad gtin",
      { ...buildProductJsonLd(FACTS), gtin: "4006381333932" },
      ["jsonld_gtin_unverified"],
    ],
    [
      "other sku",
      { ...buildProductJsonLd(FACTS), sku: "SKU-2" },
      ["jsonld_sku_mismatch"],
    ],
    [
      "other brand",
      { ...buildProductJsonLd(FACTS), brand: "Someone else" },
      ["jsonld_brand_mismatch"],
    ],
    [
      "other brand object",
      {
        ...buildProductJsonLd(FACTS),
        brand: { "@type": "Brand", name: "Other" },
      },
      ["jsonld_brand_mismatch"],
    ],
    [
      "no offer",
      { ...buildProductJsonLd(FACTS), offers: undefined },
      ["jsonld_offer_missing"],
    ],
    [
      "price",
      {
        ...buildProductJsonLd(FACTS),
        offers: [{ "@type": "Offer", price: 19.99, priceCurrency: "EUR" }],
      },
      ["jsonld_price_mismatch"],
    ],
    [
      "currency",
      {
        ...buildProductJsonLd(FACTS),
        offers: { "@type": "Offer", price: "24.99", priceCurrency: "USD" },
      },
      ["jsonld_currency_mismatch"],
    ],
    [
      "availability",
      {
        ...buildProductJsonLd(FACTS),
        offers: {
          "@type": "Offer",
          price: "24.99",
          priceCurrency: "EUR",
          availability: "https://schema.org/OutOfStock",
        },
      },
      ["jsonld_unverified_availability"],
    ],
  ])("%s", (_l, ld, expected) => {
    expect(codes(validateProductJsonLd(ld, FACTS))).toEqual(expected)
  })

  it("flags a price or availability that no fact supports", () => {
    const facts = { ...FACTS, price: null, availability: null }
    expect(
      codes(validateProductJsonLd(buildProductJsonLd(FACTS), facts))
    ).toEqual(["jsonld_price_unverified"])
    const noStock = { ...FACTS, availability: null }
    expect(
      codes(validateProductJsonLd(buildProductJsonLd(FACTS), noStock))
    ).toEqual(["jsonld_unverified_availability"])
  })

  it("compares prices numerically and normalises currency case (L5, L6)", () => {
    const facts = { ...FACTS, price: { amount_minor: 1990, currency: "EUR" } }
    const base = buildProductJsonLd(facts)
    expect((base.offers as Record<string, unknown>).priceCurrency).toBe("EUR")
    expect(codes(validateProductJsonLd(base, facts))).toEqual([])
    for (const price of ["19.9", 19.9, "19.90", "19.900"]) {
      const ld = {
        ...base,
        offers: { "@type": "Offer", price, priceCurrency: "eur" },
      }
      expect(codes(validateProductJsonLd(ld, facts))).toEqual([])
    }
    for (const price of ["19.91", "19.901", "1e3", "-19.90", " "]) {
      const ld = {
        ...base,
        offers: { "@type": "Offer", price, priceCurrency: "EUR" },
      }
      expect(codes(validateProductJsonLd(ld, facts))).toEqual([
        "jsonld_price_mismatch",
      ])
    }
    // a brand or sku the facts do not hold is a mismatch
    expect(
      codes(
        validateProductJsonLd({ ...base, sku: "X" }, { ...facts, sku: null })
      )
    ).toEqual(["jsonld_sku_mismatch"])
    expect(
      codes(
        validateProductJsonLd(
          { ...base, brand: "X" },
          { ...facts, brand: null }
        )
      )
    ).toEqual(["jsonld_brand_mismatch"])
    expect(parsePriceToMinor("500", "JPY")).toBe(500)
    expect(parsePriceToMinor("500.5", "jpy")).toBeNull()
    expect(parsePriceToMinor(Number.POSITIVE_INFINITY, "eur")).toBeNull()
    expect(parsePriceToMinor("1", "usd")).toBeNull()
    expect(parsePriceToMinor("99999999999999999999", "eur")).toBeNull()
  })

  it("formats prices and checks GTINs", () => {
    expect(formatPrice(5, "eur")).toBe("0.05")
    expect(formatPrice(123456, "eur")).toBe("1234.56")
    expect(formatPrice(500, "jpy")).toBe("500")
    expect(formatPrice(-1, "eur")).toBeNull()
    expect(formatPrice(1.5, "eur")).toBeNull()
    expect(formatPrice(1, "usd")).toBeNull()
    expect(validGtin("4006381333931")).toBe(true)
    expect(validGtin("96385074")).toBe(true)
    expect(validGtin("4006381333930")).toBe(false)
    expect(validGtin("abc")).toBe(false)
  })
})

describe("structured data: storefront-shaped data (B128-04)", () => {
  // Store API prices are major-unit numbers (19.99), never minor units.
  it.each([
    [19.99, 1999],
    [0.1, 10],
    [1.15, 115],
    [4.35, 435],
    [1.005, null],
    [1e21, null],
  ])("converts major-unit price %p to %p minor units exactly", (n, minor) => {
    expect(parsePriceToMinor(n, "EUR")).toBe(minor)
  })

  it("product page JSON-LD snapshot (nl and de), price/currency/availability match", () => {
    for (const lang of ["nl", "de"] as const) {
      const minor = parsePriceToMinor(19.9, "EUR")!
      const facts = {
        ...FACTS,
        url: `${BASE}/${lang}/products/lamp`,
        price: { amount_minor: minor, currency: "EUR" },
      }
      const ld = buildProductJsonLd(facts)
      expect(ld).toMatchSnapshot(lang)
      expect(validateProductJsonLd(ld, facts)).toEqual([])
      const offer = ld.offers as Record<string, string>
      expect(offer.price).toBe("19.90")
      expect(offer.priceCurrency).toBe("EUR")
      expect(offer.availability).toBe("https://schema.org/InStock")
    }
  })

  it("omits offers (no guessed price) when the price is unavailable or in an unknown currency", () => {
    for (const price of [null, { amount_minor: 100, currency: "xyz" }]) {
      const ld = buildProductJsonLd({ ...FACTS, price })
      expect("offers" in ld).toBe(false)
      expect(
        validateProductJsonLd(ld, { ...FACTS, price }).filter(
          (f) => f.severity !== "info"
        )
      ).toEqual([])
    }
  })

  it("serializes hostile product text so it cannot close the script tag", () => {
    const facts = {
      ...FACTS,
      name: "</script><script>alert(1)</script> \u2028 <!--",
    }
    const out = serializeJsonLd(buildProductJsonLd(facts))
    expect(out).not.toContain("<")
    expect(out).not.toContain("\u2028")
    expect(JSON.parse(out).name).toContain("</script><script>")
  })

  it("nl and de pages are reciprocal alternates and a one-sided hreflang is caught", () => {
    const pages = [
      page("nl", "/nl/products/lamp", {
        alternates: [{ locale: "de", url: `${BASE}/de/products/lamp` }],
      }),
      page("de", "/de/products/lamp", {
        locale: "de",
        alternates: [{ locale: "nl", url: `${BASE}/nl/products/lamp` }],
      }),
    ]
    expect(buildSitemap(pages, SITE).entries).toMatchSnapshot("sitemap")
    const broken = [pages[0], { ...pages[1], alternates: [] }]
    expect(
      runSeoChecks({ site: SITE, pages: broken }).findings.map((f) => f.code)
    ).toContain("hreflang_not_reciprocal")
  })
})

describe("duplicates", () => {
  it("tokenises and shingles", () => {
    expect(tokenize("Ｈello, WORLD! ünïcode-42")).toEqual([
      "hello",
      "world",
      "ünïcode",
      "42",
    ])
    expect([...shingles(["a", "b", "c", "d"])]).toEqual(["a b c", "b c d"])
    expect(similarityBp(new Set(), new Set())).toBe(0)
    expect(similarityBp(new Set(["x", "y"]), new Set(["x"]))).toBe(5000)
  })

  it("finds duplicates, near duplicates and thin text per locale only", () => {
    const nearB = LONG_TEXT_A.replace(
      "waking anyone",
      "disturbing the neighbours upstairs at all"
    )
    const f = checkDuplicates([
      {
        subject: { type: "product", id: "a" },
        locale: "en",
        text: LONG_TEXT_A,
      },
      {
        subject: { type: "product", id: "b" },
        locale: "en",
        text: LONG_TEXT_A.toUpperCase() + "!!",
      },
      {
        subject: { type: "product", id: "c" },
        locale: "en",
        text: LONG_TEXT_B,
      },
      {
        subject: { type: "product", id: "d" },
        locale: "nl",
        text: LONG_TEXT_A,
      },
      {
        subject: { type: "product", id: "e" },
        locale: "en",
        text: "Too short to judge.",
      },
      {
        subject: { type: "product", id: "g" },
        locale: "de",
        text: LONG_TEXT_B,
      },
      {
        subject: { type: "product", id: "h" },
        locale: "de",
        text: nearB.replace(LONG_TEXT_A, LONG_TEXT_B),
      },
    ])
    expect(codes(f.filter((x) => ["a", "b"].includes(x.subject.id)))).toEqual([
      "content_duplicate",
      "content_duplicate",
    ])
    expect(f.find((x) => x.subject.id === "a")?.details).toEqual({
      other: "b",
      similarity_bp: 10000,
    })
    expect(codes(f.filter((x) => x.subject.id === "e"))).toEqual([
      "content_thin",
    ])
    expect(f.some((x) => x.subject.id === "c" || x.subject.id === "d")).toBe(
      false
    )
    const near = checkDuplicates([
      {
        subject: { type: "product", id: "x" },
        locale: "en",
        text: LONG_TEXT_A,
      },
      { subject: { type: "product", id: "y" }, locale: "en", text: nearB },
    ])
    const bp = near[0]?.details?.similarity_bp as number
    expect(bp).toBeLessThan(DUPLICATE_THRESHOLD_BP)
    expect(codes(near)).toEqual([
      "content_near_duplicate",
      "content_near_duplicate",
    ])
  })

  it("refuses inputs too large to compare", () => {
    const texts = Array.from({ length: MAX_TEXTS_PER_LOCALE + 1 }, (_, i) => ({
      subject: { type: "page" as const, id: String(i) },
      locale: "en" as const,
      text: `${LONG_TEXT_A} ${i}`,
    }))
    expect(() => checkDuplicates(texts)).toThrow("too_many_texts")
  })
})

describe("runSeoChecks", () => {
  it("aggregates, sorts deterministically and counts", () => {
    const r = runSeoChecks({
      site: { hosts: ["SHOP.example"] },
      metadata: [cleanSubject(), subjectWith({}, ["nl"])],
      pages: [...cleanGraph(), page("orphan", "/orphan")],
      graph_complete: true,
      content: [
        { subject: { type: "product", id: "t" }, locale: "nl", text: "kort" },
      ],
      products: [
        {
          facts: FACTS,
          jsonld: { ...buildProductJsonLd(FACTS), aggregateRating: {} },
        },
      ],
    })
    expect(r.rules_version).toBe("seo-v1")
    expect(r.findings.map((f) => f.code)).toEqual([
      "jsonld_unverified_rating",
      "locale_missing",
      "orphan_page",
      "content_thin",
    ])
    expect(r.counts).toEqual({ error: 2, warning: 2, info: 0 })
    expect(r.completeness.map((c) => c.completeness_bp)).toEqual([10000, 0])
    expect(r.sitemap).toHaveLength(5)
    codes(r.findings)
  })

  it("works with only a site", () => {
    expect(runSeoChecks({ site: SITE })).toMatchObject({
      findings: [],
      sitemap: [],
      completeness: [],
    })
  })

  it("sorts ties by locale and code", () => {
    const s = { type: "page" as const, id: "a" }
    const sorted = sortFindings([
      { code: "b", severity: "info", subject: s, locale: "nl", message: "" },
      { code: "a", severity: "info", subject: s, locale: "nl", message: "" },
      { code: "c", severity: "info", subject: s, locale: null, message: "" },
    ])
    expect(sorted.map((f) => f.code)).toEqual(["c", "a", "b"])
  })
})

afterAll(() => {
  // Every finding code has at least one fixture that produces it.
  expect([...SEO_FINDING_CODES].filter((c) => !emitted.has(c))).toEqual([])
})
