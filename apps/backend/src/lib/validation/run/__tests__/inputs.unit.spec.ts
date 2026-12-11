import { evaluate } from "../run"
import { buildInputs, imageUrls } from "../inputs"
import { defaultImageChecker } from "../medusa"
import type { RawPrice, RawValidation } from "../ports"
import { attested, price, regionPrice, validRaw } from "./fakes"

const build = (patch: Partial<RawValidation> = {}) =>
  buildInputs(validRaw(patch), [])
const withPrices = (prices: RawPrice[], patch: Partial<RawValidation> = {}) => {
  const raw = validRaw(patch)
  raw.product!.variants = [{ ...raw.product!.variants[0], prices }]
  return buildInputs(raw, []).prices.map((p) => [
    p.market,
    p.price.amount_minor,
    p.includes_vat,
  ])
}

describe("buildInputs", () => {
  it("builds inputs of a sound product that pass with warnings only", async () => {
    const raw = validRaw()
    const images = await defaultImageChecker(imageUrls(raw))
    expect(evaluate(buildInputs(raw, images)).status).toBe(
      "passed_with_warnings"
    )
  })

  describe("gtin", () => {
    const gtin = (v: Partial<RawValidation["supplier_variants"][number]>) => {
      const raw = validRaw()
      Object.assign(raw.supplier_variants[0], v)
      return buildInputs(raw, []).supplier_variants[0].gtin
    }
    it("passes an invalid identifier on, so the check fails", () => {
      const raw = validRaw()
      raw.supplier_variants[0].gtin = null
      raw.supplier_variants[0].raw_identifiers = { gtin: "12345" }
      const i = buildInputs(raw, [])
      expect(i.supplier_variants[0].gtin).toBe("12345")
      expect(
        evaluate(i).results.find((r) => r.check_id === "identity.gtin_valid")!
          .status
      ).toBe("failed")
    })
    it("prefers the valid one and leaves a missing one null", () => {
      expect(gtin({ raw_identifiers: { gtin: "12345" } })).toBe("4006381333931")
      expect(gtin({ gtin: null, raw_identifiers: { ean: "1" } })).toBeNull()
    })
  })

  describe("prices", () => {
    it("takes the region price, else the EUR price", () => {
      expect(withPrices([price(10), regionPrice("12.5", "reg_nl")])).toEqual([
        ["nl", "1250", true],
        ["de", "1000", true],
      ])
    })
    it("ignores price lists, customer groups, other currencies and quantity tiers", () => {
      expect(
        withPrices([
          price(20),
          price(5, { price_list_id: "plist_1" }),
          price(6, {
            rules_count: 1,
            rules: [
              { attribute: "customer.groups.id", operator: "eq", value: "g" },
            ],
          }),
          regionPrice(7, "reg_nl", { rules_count: 2 }),
          price(8, { currency_code: "usd" }),
          price(9, { min_quantity: 10 }),
        ])
      ).toEqual([
        ["nl", "2000", true],
        ["de", "2000", true],
      ])
    })
    it("leaves a gap for an unreadable region price instead of falling back", () => {
      expect(withPrices([price(10), regionPrice("12.345", "reg_nl")])).toEqual([
        ["de", "1000", true],
      ])
    })
    it("has no price without a price, a region or an EUR region", () => {
      expect(withPrices([])).toEqual([])
      expect(
        withPrices([price(10)], {
          regions: [{ id: "reg_nl", currency_code: "usd", countries: ["nl"] }],
        })
      ).toEqual([])
    })
    it("keeps an unknown VAT basis null", () => {
      expect(withPrices([price(10)], { price_preferences: [] })).toEqual([
        ["nl", "1000", null],
        ["de", "1000", null],
      ])
    })
    it("applies a disagreeing region preference to region prices only", () => {
      const price_preferences = [
        { attribute: "currency_code", value: "eur", is_tax_inclusive: true },
        { attribute: "region_id", value: "reg_nl", is_tax_inclusive: false },
      ]
      expect(
        withPrices([regionPrice(10, "reg_nl")], { price_preferences })
      ).toEqual([["nl", "1000", null]])
      expect(withPrices([price(10)], { price_preferences })[0]).toEqual([
        "nl",
        "1000",
        true,
      ])
    })
  })

  it("keeps a missing translation null, never the German text", () => {
    const { content } = build({ nl: null })
    expect(content["nl-NL"]).toBeNull()
    expect(content["de-DE"]!.title).toBe("Blaue Tasse")
    expect(
      build({ nl: { title: "Mok", description: null } }).content["nl-NL"]
    ).toEqual({ title: "Mok", description: null })
  })

  it("leaves a variant without an offer unknown", () => {
    const v = build({ offers: [] }).supplier_variants[0]
    expect(v).toMatchObject({
      stock_state: null,
      stock_stale: null,
      stock_observed_at: null,
      stock_run_id: null,
      cost: null,
      cost_run_id: null,
      cost_includes_vat: null,
      cost_status: null,
      cost_observed_at: null,
    })
  })

  it("maps research: never scored is null, an unreadable disqualifier still counts", () => {
    expect(build({ score: null }).research).toBeNull()
    expect(
      build({
        score: { id: "s", disqualifiers: [{ code: "no_cost" }, {}] },
      }).research
    ).toEqual({
      score_id: "s",
      disqualifiers: ["no_cost", "unknown_disqualifier"],
    })
  })

  it("is never eligible without a supplier or a product", () => {
    for (const patch of [{ supplier: null }, { product: null, nl: null }])
      expect(["blocked", "failed"]).toContain(evaluate(build(patch)).status)
  })

  describe("shipping options", () => {
    const options = (o: Partial<RawValidation["shipping_options"][number]>) =>
      build({
        shipping_options: [
          {
            id: "so",
            type_code: "standard",
            rules: [],
            countries: ["nl"],
            ...o,
          },
        ],
      }).shipping_options
    it("marks the seeded type code as demo", () => {
      expect(options({})).toEqual([{ market: "nl", id: "so", is_demo: false }])
      expect(options({ type_code: "demo-test" })[0].is_demo).toBe(true)
    })
    it.each([
      ["enabled_in_store", "false"],
      ["is_return", "true"],
      ["item_total", "5000"],
    ])("leaves out an option with rule %s = %s", (attribute, value) => {
      expect(
        options({ rules: [{ attribute, operator: "eq", value }] })
      ).toEqual([])
    })
    it("leaves out other countries", () => {
      expect(options({ countries: ["fr"] })).toEqual([])
    })
  })

  it("includes a thumbnail that is not among the images", () => {
    const raw = validRaw()
    raw.product!.thumbnail = "https://img.example.test/t.jpg"
    expect(imageUrls(raw)).toContain("https://img.example.test/t.jpg")
  })

  it("attests the hash the fixture has", () => {
    const raw = validRaw()
    expect(attested(raw)[0].catalogue_hash).toBe(
      buildInputs(raw, []).catalogue_hash
    )
  })
})

describe("defaultImageChecker", () => {
  it("knows local demo images only", async () => {
    const facts = await defaultImageChecker([
      "/demo/mug.svg",
      "/demo/../x.svg",
      "https://img.example.test/a.jpg",
    ])
    expect(facts.map((f) => [f.kind, f.outcome])).toEqual([
      ["local_demo", "ok"],
      ["remote", "not_checked"],
      ["remote", "not_checked"],
    ])
  })
})
