import {
  buildFeed,
  feedShippingPrice,
  formatPrice,
  toTsv,
  toXml,
  type FeedProduct,
  type FeedStore,
} from "../build"

/**
 * B114-04: feed validity edges (required fields, escaping, currency and
 * locale, store isolation) for the Google Merchant feed builder.
 */

const store: FeedStore = {
  id: "acstore_1",
  sales_channel_id: "sc_a",
  market: "nl",
  currency: "eur",
  locales: ["nl"],
  storefront_url: "https://shop.example.test",
}
const product = (over: Partial<FeedProduct> = {}): FeedProduct => ({
  id: "prod_1",
  handle: "mug",
  title: "Mug",
  description: "A mug",
  thumbnail: "https://img.example.test/m.jpg",
  status: "published",
  metadata: {},
  sales_channels: [{ id: "sc_a" }],
  variants: [{ id: "var_1", sku: "MUG-1", amount: 12.5 }],
  ...over,
})

/** XML 1.0 Char production: a lone surrogate or control char is invalid. */
const XML_INVALID =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/

describe("feed required fields", () => {
  it.each([
    ["no handle", { handle: "  " }],
    ["no title", { title: "\u0001" }],
    ["no image", { thumbnail: null }],
    ["http image", { thumbnail: "http://img.example.test/m.jpg" }],
    [
      "image with credentials",
      { thumbnail: "https://u:p@img.example.test/m.jpg" },
    ],
    ["image not a url", { thumbnail: "m.jpg" }],
    ["draft", { status: "draft" }],
    ["no status", { status: null }],
    ["no variants", { variants: null }],
  ])("skips a product with %s", (_n, over) => {
    expect(buildFeed(store, [product(over as Partial<FeedProduct>)])).toEqual(
      []
    )
  })

  it("falls back to the title for a blank description and caps lengths", () => {
    const [a] = buildFeed(store, [
      product({ description: " \u0007 ", title: "t".repeat(400) }),
    ])
    expect(a.title).toHaveLength(150)
    expect(a.description).toBe(a.title)
    const [b] = buildFeed(store, [product({ description: "d".repeat(6000) })])
    expect(b.description).toHaveLength(5000)
  })

  it("never cuts a surrogate pair in half at the length caps", () => {
    const title = "a".repeat(149) + "\u{1F600}" + "tail"
    const description = "b".repeat(4999) + "\u{1F600}"
    const [i] = buildFeed(store, [product({ title, description })])
    expect(i.title).not.toMatch(XML_INVALID)
    expect(i.description).not.toMatch(XML_INVALID)
    expect(toXml(store, [i])).not.toMatch(XML_INVALID)
    expect(i.title.startsWith("a".repeat(149))).toBe(true)
  })

  it("lists every priced variant of a product, one item each", () => {
    const items = buildFeed(store, [
      product({
        variants: [
          { id: "var_1", sku: "A", amount: 10 },
          { id: "var_2", sku: null, amount: "0" },
          { id: "var_3", sku: " ", amount: "7.1" },
          { id: "var_4", amount: undefined },
        ],
      }),
    ])
    expect(items.map((i) => [i.id, i.item_group_id, i.price])).toEqual([
      ["A", "prod_1", "10.00 EUR"],
      ["var_3", "prod_1", "7.10 EUR"],
    ])
  })
})

describe("feed currency, price and locale", () => {
  it.each([
    [null, null],
    ["", null],
    ["abc", null],
    [-1, null],
    [0, null],
    [Number.NaN, null],
    [Number.POSITIVE_INFINITY, null],
    [{}, null],
    [0.004, "0.00 EUR"],
    ["19.999", "20.00 EUR"],
    [1000000, "1000000.00 EUR"],
  ])("formatPrice(%p) = %p", (v, out) => {
    expect(formatPrice(v)).toBe(out)
  })

  it.each(["EUR", "usd", ""])("lists nothing for store currency %p", (c) => {
    expect(buildFeed({ ...store, currency: c }, [product()])).toEqual([])
  })

  it.each([
    ["https://shop.example.test", "https://shop.example.test/nl/products/mug"],
    [
      "https://shop.example.test///",
      "https://shop.example.test/nl/products/mug",
    ],
    [
      "https://shop.example.test/base/",
      "https://shop.example.test/base/nl/products/mug",
    ],
  ])("builds links from storefront %p", (url, link) => {
    const [i] = buildFeed({ ...store, storefront_url: url }, [product()])
    expect(i.link).toBe(link)
  })

  it.each([
    ["http://shop.example.test"],
    ["https://u:p@shop.example.test"],
    ["not a url"],
    [""],
  ])("lists nothing for storefront %p", (url) => {
    expect(buildFeed({ ...store, storefront_url: url }, [product()])).toEqual(
      []
    )
  })

  it("uses the first locale, else the market, and encodes handle and locale", () => {
    const p = product({ handle: "mok & co/1?x" })
    const [a] = buildFeed({ ...store, locales: ["de-AT", "nl"] }, [p])
    expect(a.link).toBe(
      "https://shop.example.test/de-AT/products/mok%20%26%20co%2F1%3Fx"
    )
    for (const locales of [[], null, "nl", [3], {}]) {
      const [b] = buildFeed({ ...store, market: "de", locales }, [p])
      expect(b.link.startsWith("https://shop.example.test/de/")).toBe(true)
    }
  })

  it("charges shipping up to the threshold and none from it, per market", () => {
    expect(feedShippingPrice("nl", "0.01 EUR")).toBe("4.95 EUR")
    for (const m of ["nl", "de"] as const) {
      const prices = [1, 10, 49.99, 50, 75, 100, 500].map((n) =>
        feedShippingPrice(m, `${n.toFixed(2)} EUR`)
      )
      // Monotone: once free, it stays free.
      const firstFree = prices.indexOf("0.00 EUR")
      expect(firstFree).toBeGreaterThan(0)
      expect(prices.slice(firstFree).every((p) => p === "0.00 EUR")).toBe(true)
      expect(prices.slice(0, firstFree).every((p) => p !== "0.00 EUR")).toBe(
        true
      )
    }
  })
})

describe("feed store isolation", () => {
  it("lists only products linked to the store's own channel", () => {
    const items = buildFeed(store, [
      product({ id: "p_own" }),
      product({ id: "p_other", sales_channels: [{ id: "sc_b" }] }),
      product({ id: "p_none", sales_channels: [] }),
      product({ id: "p_null", sales_channels: null }),
      product({
        id: "p_both",
        sales_channels: [{ id: "sc_b" }, { id: "sc_a" }],
      }),
      product({ id: "p_bad", sales_channels: [null as any, { id: "SC_A" }] }),
    ])
    expect(items.map((i) => i.item_group_id)).toEqual(["p_own", "p_both"])
  })

  it("two stores over the same catalogue get disjoint feeds with their own market data", () => {
    const de: FeedStore = {
      ...store,
      id: "acstore_2",
      sales_channel_id: "sc_b",
      market: "de",
      locales: ["de"],
      storefront_url: "https://de.example.test",
    }
    const all = [
      product({ id: "p_nl" }),
      product({ id: "p_de", sales_channels: [{ id: "sc_b" }] }),
    ]
    const nl = buildFeed(store, all)
    const d = buildFeed(de, all)
    expect(nl.map((i) => i.item_group_id)).toEqual(["p_nl"])
    expect(d.map((i) => i.item_group_id)).toEqual(["p_de"])
    expect(d[0]).toMatchObject({ shipping_country: "DE" })
    expect(d[0].link.startsWith("https://de.example.test/de/")).toBe(true)
    expect(toXml(de, d)).not.toContain("shop.example.test")
  })
})

describe("feed serialisation", () => {
  it("escapes every text field and the channel header in XML", () => {
    const evil = `"<x>&'`
    const [i] = buildFeed(
      { ...store, storefront_url: "https://shop.example.test/?a=1&b=2" },
      [
        product({
          id: `p${evil}`,
          title: `t${evil}`,
          description: `d${evil}`,
          metadata: { brand: `b${evil}` },
          variants: [{ id: "v", sku: `s${evil}`, amount: 1 }],
        }),
      ]
    )
    const xml = toXml(
      { ...store, storefront_url: "https://shop.example.test/?a=1&b=2" },
      [i]
    )
    expect(xml).not.toContain("<x>")
    expect(xml).not.toMatch(/&(?!amp;|lt;|gt;|quot;)/)
    expect(xml).toContain("<title>t&quot;&lt;x&gt;&amp;'</title>")
    expect(xml).toContain("<g:brand>b&quot;&lt;x&gt;&amp;'</g:brand>")
    expect(xml).toContain("<g:id>s&quot;&lt;x&gt;&amp;'</g:id>")
    // Balanced item tags: one open, one close per item.
    expect(xml.match(/<item>/g)).toHaveLength(1)
    expect(xml.match(/<\/item>/g)).toHaveLength(1)
  })

  it("writes an empty but valid channel with no items", () => {
    const xml = toXml(store, [])
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
    expect(xml).toContain('xmlns:g="http://base.google.com/ns/1.0"')
    expect(xml).not.toContain("<item>")
    expect(xml.endsWith("</channel></rss>")).toBe(true)
    expect(toTsv([])).toBe(
      "id\titem_group_id\ttitle\tdescription\tlink\timage_link\tprice\tavailability\tcondition\tbrand\tgtin\tshipping_country\tshipping_price\n"
    )
  })

  it("keeps one TSV row per item with 13 columns, empty optional cells", () => {
    const items = buildFeed(store, [
      product({ title: "a\r\n\tb", description: "x\n\ny" }),
    ])
    const rows = toTsv(items).split("\n")
    expect(rows).toHaveLength(3) // header, item, trailing ""
    const cells = rows[1].split("\t")
    expect(cells).toHaveLength(13)
    expect(cells[2]).toBe("a b")
    expect(cells[3]).toBe("x y")
    expect(cells[9]).toBe("") // brand
    expect(cells[10]).toBe("") // gtin
  })
})
