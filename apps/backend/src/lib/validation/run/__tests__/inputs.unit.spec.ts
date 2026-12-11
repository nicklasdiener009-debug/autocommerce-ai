import { evaluate } from "../run"
import { buildInputs, imageUrls } from "../inputs"
import type { RawPrice, RawValidation } from "../ports"
import {
  attested,
  fakeImageChecker,
  price,
  regionPrice,
  translate,
  validRaw,
} from "./fakes"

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
    const images = await fakeImageChecker(imageUrls(raw))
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

  describe("text as the Store API shows it", () => {
    const content = (change: (raw: RawValidation) => void) => {
      const raw = validRaw()
      change(raw)
      return buildInputs(raw, []).content
    }
    const base = {
      title: "Blaue Tasse",
      description: "Eine blaue Tasse aus Keramik mit 300 ml Inhalt.",
    }
    it("lets a German row override the base text per field", () => {
      expect(
        content((r) => translate(r, "de-DE", "prod_1", { title: "Becher" }))[
          "de-DE"
        ]
      ).toEqual({ ...base, title: "Becher" })
    })
    it.each([
      ["blank", "  "],
      ["null", null],
      ["not text", 5],
    ])("ignores a German value that is %s", (_, title) => {
      expect(
        content((r) => translate(r, "de-DE", "prod_1", { title }))["de-DE"]
      ).toEqual(base)
    })
    it("never fills an empty base field from a row, as Medusa does not", () => {
      const c = content((r) => {
        r.product!.description = null
        translate(r, "de-DE", "prod_1", { description: "Text" })
      })
      expect(c["de-DE"]!.description).toBeNull()
      expect(c["nl-NL"]!.description).toBeNull()
    })
    it("keeps missing Dutch text missing where customers would read German", () => {
      expect(content((r) => (r.translations = []))["nl-NL"]).toBeNull()
      for (const description of [null, "", " "])
        expect(
          content((r) => translate(r, "nl-NL", "prod_1", { description }))[
            "nl-NL"
          ]
        ).toEqual({ title: "Blauwe mok", description: null })
    })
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
    for (const patch of [
      { supplier: null },
      { product: null, translations: [] },
    ])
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
