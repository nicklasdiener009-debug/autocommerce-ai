import {
  FEED_SHIPPING_PRICE,
  buildFeed,
  feedShippingPrice,
  formatPrice,
  toTsv,
  toXml,
  type FeedProduct,
  type FeedStore,
} from "../build"

const store: FeedStore = {
  id: "acstore_1",
  sales_channel_id: "sc_a",
  market: "nl",
  currency: "eur",
  locales: ["nl", "en"],
  storefront_url: "https://shop.example.test/",
}
const product = (over: Partial<FeedProduct> = {}): FeedProduct => ({
  id: "prod_1",
  handle: "mug",
  title: "Mug <big> & blue",
  description: "A mug",
  thumbnail: "https://img.example.test/m.jpg",
  status: "published",
  metadata: { brand: "Acme" },
  sales_channels: [{ id: "sc_a" }],
  variants: [
    { id: "var_1", sku: "MUG-1", barcode: "4006381333931", amount: 12.5 },
  ],
  ...over,
})

describe("product feed mapping", () => {
  it("maps a published product", () => {
    const [i] = buildFeed(store, [product()])
    expect(i).toMatchObject({
      id: "MUG-1",
      item_group_id: "prod_1",
      link: "https://shop.example.test/nl/products/mug",
      image_link: "https://img.example.test/m.jpg",
      price: "12.50 EUR",
      availability: "in_stock",
      brand: "Acme",
      gtin: "4006381333931",
      shipping_country: "NL",
      shipping_price: "4.95 EUR",
    })
  })
  it("uses DE shipping for a DE store and drops invalid gtin / brand", () => {
    const [i] = buildFeed({ ...store, market: "de", locales: [] }, [
      product({
        metadata: {},
        variants: [{ id: "var_2", barcode: "12ab", amount: "3" }],
      }),
    ])
    expect(i.shipping_country).toBe("DE")
    expect(i.shipping_price).toBe(FEED_SHIPPING_PRICE.DE)
    expect(i.id).toBe("var_2")
    expect(i.link).toContain("/de/products/")
    expect(i).not.toHaveProperty("gtin")
    expect(i).not.toHaveProperty("brand")
  })
  it("writes free shipping from the D-045 threshold (IR-W2-77 M1)", () => {
    const at = (amount: number, market: "nl" | "de" = "nl") =>
      buildFeed({ ...store, market }, [
        product({ variants: [{ id: "v", sku: "S", amount }] }),
      ])[0].shipping_price
    expect(at(49.99)).toBe("4.95 EUR")
    expect(at(50)).toBe("0.00 EUR")
    expect(at(120)).toBe("0.00 EUR")
    expect(at(49.99, "de")).toBe("5.95 EUR")
    expect(at(50, "de")).toBe("0.00 EUR")
    expect(feedShippingPrice("nl", "50.00 EUR")).toBe("0.00 EUR")
  })
  it.each([
    ["draft", { status: "draft" }],
    ["other store", { sales_channels: [{ id: "sc_b" }] }],
    ["no channel", { sales_channels: null }],
    ["no image", { thumbnail: null }],
    ["http image", { thumbnail: "http://img.example.test/m.jpg" }],
    ["no handle", { handle: "" }],
    ["no title", { title: " " }],
  ])("excludes: %s", (_n, over) => {
    expect(buildFeed(store, [product(over as Partial<FeedProduct>)])).toEqual(
      []
    )
  })
  it("excludes variants without a positive price", () => {
    const items = buildFeed(store, [
      product({
        variants: [
          { id: "a", amount: undefined },
          { id: "b", amount: 0 },
          { id: "c", amount: -1 },
          { id: "d", amount: "x" },
          { id: "e", amount: 1 },
        ],
      }),
    ])
    expect(items.map((i) => i.id)).toEqual(["e"])
  })
  it("returns nothing for a non-https storefront or non-eur store", () => {
    expect(
      buildFeed({ ...store, storefront_url: "http://x.test" }, [product()])
    ).toEqual([])
    expect(buildFeed({ ...store, currency: "usd" }, [product()])).toEqual([])
  })
  it("strips XML-invalid characters but keeps valid pairs", () => {
    const [i] = buildFeed(store, [
      product({ title: "A\ufffeB\uffffC\ud800D\udc00E😀" }),
    ])
    expect(i.title).toBe("ABCDE😀")
  })
  it("formats prices", () => {
    expect(formatPrice("7")).toBe("7.00 EUR")
    expect(formatPrice(NaN)).toBeNull()
  })
  it("escapes XML and flattens TSV", () => {
    const items = buildFeed(store, [product({ description: "a\tb\nc" })])
    const xml = toXml(store, items)
    expect(xml).toContain("Mug &lt;big&gt; &amp; blue")
    expect(xml).toContain("<g:price>12.50 EUR</g:price>")
    expect(xml).toContain(
      "<g:shipping><g:country>NL</g:country><g:price>4.95 EUR</g:price></g:shipping>"
    )
    const lines = toTsv(items).trim().split("\n")
    expect(lines).toHaveLength(2)
    expect(lines[1].split("\t")[3]).toBe("a b c")
  })
})
