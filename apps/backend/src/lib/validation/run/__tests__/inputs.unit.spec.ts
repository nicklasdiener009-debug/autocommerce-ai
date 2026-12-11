import { evaluate } from "../run"
import { buildInputs, imageUrls } from "../inputs"
import type { RawPrice, RawPromotion, RawValidation } from "../ports"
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
    describe("with another price", () => {
      const list = (p: Partial<NonNullable<RawPrice["price_list"]>> = {}) => ({
        price_list_id: "plist_1",
        price_list: {
          status: "active",
          starts_at: null,
          ends_at: null,
          rules_count: 0,
          rules: [],
          ...p,
        },
      })
      const ruled = (attribute: string, value = "x"): Partial<RawPrice> => ({
        rules_count: 1,
        rules: [{ attribute, operator: "eq", value }],
      })
      const markets = (p: Partial<RawPrice>) =>
        withPrices([price(20), price(5, p)]).map(([m]) => m)
      const group = { attribute: "customer.groups.id" }

      it.each<[string, Partial<RawPrice>]>([
        ["an active price list", list()],
        ["a list that starts later", list({ starts_at: "2099-01-01" })],
        ["a list that ends later", list({ ends_at: "2099-01-01" })],
        [
          "a list with another rule",
          list({ rules_count: 1, rules: [{ attribute: "region_id" }] }),
        ],
        [
          "a list whose group rule is not counted",
          list({ rules_count: 0, rules: [group] }),
        ],
        ["a list for groups", list({ rules_count: 1, rules: [group] })],
        ["an unreadable list", { price_list_id: "plist_1" }],
        ["a tier within the line limit", { min_quantity: 10 }],
        ["a price up to a quantity", { max_quantity: 1 }],
        ["a customer group price", ruled("customer.groups.id")],
        ["an order value price", ruled("item_total")],
        ["more rules than can be read", { rules_count: 1 }],
      ])("%s leaves out the pair", (_, p) => {
        expect(markets(p)).toEqual([])
      })

      it.each<[string, Partial<RawPrice>]>([
        ["a draft list", list({ status: "draft" })],
        ["an ended list", list({ ends_at: "2026-12-11T11:59:59.000Z" })],
        ["a tier above the line limit", { min_quantity: 11 }],
        ["another currency", { currency_code: "usd", ...list() }],
        ["a region that is no market", ruled("region_id", "reg_fr")],
      ])("%s does not matter", (_, p) => {
        expect(withPrices([price(20), price(5, p)])).toEqual([
          ["nl", "2000", true],
          ["de", "2000", true],
        ])
      })

      it("leaves out only the market it applies to", () => {
        expect(markets({ ...ruled("region_id", "reg_nl"), ...list() })).toEqual(
          ["de"]
        )
      })
      it("blocks the margin check", () => {
        const raw = validRaw()
        raw.product!.variants[0].prices.push(price(5, list()))
        const margin = evaluate(buildInputs(raw, [])).results.find(
          (r) => r.check_id === "commercial.margin"
        )
        expect(margin!.status).toBe("blocked")
      })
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

  describe("automatic promotions", () => {
    const promo = (p: Partial<RawPromotion> = {}): RawPromotion => ({
      id: "promo_1",
      status: "active",
      target_type: "items",
      campaign_ends_at: null,
      target_rules: [],
      ...p,
    })
    const ids = (p: Partial<RawPromotion>) =>
      build({ promotions: [promo(p)] }).automatic_promotion_ids
    const productId = validRaw().link.product_id!
    const onProducts = (values: string[], operator = "in") => ({
      target_rules: [{ attribute: "items.product.id", operator, values }],
    })

    it.each<[string, Partial<RawPromotion>]>([
      ["an active item promotion", {}],
      ["an order promotion", { target_type: "order" }],
      ["an unreadable target", { target_type: null }],
      ["a campaign that ends later", { campaign_ends_at: "2099-01-01" }],
      ["a promotion for this product", onProducts([productId, "prod_x"])],
      [
        "a rule on something else",
        {
          target_rules: [
            {
              attribute: "items.product.categories.id",
              operator: "in",
              values: ["pcat_x"],
            },
          ],
        },
      ],
      ["a product rule with another operator", onProducts(["prod_x"], "ne")],
    ])("%s could apply", (_, p) => {
      expect(ids(p)).toEqual(["promo_1"])
    })

    it.each<[string, Partial<RawPromotion>]>([
      ["a draft", { status: "draft" }],
      ["an inactive promotion", { status: "inactive" }],
      ["an ended campaign", { campaign_ends_at: "2000-01-01" }],
      ["a shipping promotion", { target_type: "shipping_methods" }],
      ["a promotion for other products", onProducts(["prod_x"])],
      ["one for another single product", onProducts(["prod_x"], "eq")],
    ])("%s does not", (_, p) => {
      expect(ids(p)).toEqual([])
    })

    it("blocks readiness and changes the price hash", () => {
      const without = build()
      const withPromo = build({ promotions: [promo()] })
      expect(withPromo.price_hash).not.toBe(without.price_hash)
      const result = evaluate(withPromo)
      expect(result.status).toBe("blocked")
      expect(
        result.results.find((r) => r.check_id === "commercial.no_promotion")!
          .status
      ).toBe("blocked")
    })

    it("does not change the price hash for a promotion that cannot apply", () => {
      expect(
        build({ promotions: [promo({ status: "draft" })] }).price_hash
      ).toBe(build().price_hash)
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

  describe("texts besides title and description", () => {
    const inputs = (change: (raw: RawValidation) => void = () => undefined) => {
      const raw = validRaw()
      change(raw)
      return buildInputs(raw, [])
    }
    const check = (i: ReturnType<typeof inputs>, id: string) =>
      evaluate(i).results.find((r) => r.check_id === id)!
    const dutch = (i: ReturnType<typeof inputs>) =>
      Object.fromEntries(
        i.other_texts
          .filter((t) => t.locale === "nl-NL")
          .map((t) => [t.field, t.text])
      )
    const drop = (raw: RawValidation, ...ids: string[]) =>
      (raw.translations = raw.translations.filter(
        (t) => !ids.includes(t.reference_id)
      ))

    it("are listed per locale, as shown", () => {
      const i = inputs()
      expect(dutch(i)).toEqual({
        subtitle: "Voor elke dag",
        "option.opt_1.title": "Kleur",
        "option.opt_1.value.optval_1": "Blauw",
        "option.opt_1.value.optval_2": "Wit",
        "variant.variant_1.title": "Blauw",
        "variant.variant_2.title": "Wit",
      })
      expect(i.other_texts).toHaveLength(12)
      expect(i.other_texts).toContainEqual({
        locale: "de-DE",
        field: "option.opt_1.title",
        text: "Farbe",
      })
      expect(i.untranslated).toEqual([])
    })
    it("leave out empty texts, which need no translation", () => {
      const i = inputs((r) => {
        r.product!.subtitle = null
        r.product!.variants[0].title = null
      })
      expect(Object.keys(dutch(i))).not.toContain("subtitle")
      expect(Object.keys(dutch(i))).not.toContain("variant.variant_1.title")
      expect(i.untranslated).toEqual([])
    })
    it("name every Dutch field that shows German", () => {
      const i = inputs((r) => {
        drop(r, "opt_1", "optval_1", "variant_2")
        translate(r, "nl-NL", "prod_1", { subtitle: "" })
      })
      const fields = [
        "subtitle",
        "option.opt_1.title",
        "option.opt_1.value.optval_1",
        "variant.variant_2.title",
      ]
      expect(i.untranslated).toEqual(
        fields.map((field) => ({ locale: "nl-NL", field }))
      )
      expect(dutch(i)["option.opt_1.title"]).toBe("Farbe")
      expect(check(i, "content.locales_complete").status).toBe("blocked")
    })
    it("only warn for option values and variant titles", () => {
      const i = inputs((r) => drop(r, "optval_1", "variant_1"))
      expect(check(i, "content.locales_complete").status).toBe(
        "passed_with_warnings"
      )
    })
    it("count an invisible translation as none", () => {
      const i = inputs((r) =>
        translate(r, "nl-NL", "opt_1", { title: "\u200b" })
      )
      expect(i.untranslated).toEqual([
        { locale: "nl-NL", field: "option.opt_1.title" },
      ])
    })

    const addOption = (r: RawValidation, title: string) => {
      r.product!.options.push({
        id: "opt_2",
        title,
        values: [{ id: "optval_9", value: "Matt" }],
      })
      for (const v of r.product!.variants)
        v.options.push({
          option_id: "opt_2",
          value_id: "optval_9",
          value: "Matt",
        })
    }
    it("give each variant its options per locale", () => {
      const v = inputs().variants[0]
      expect(v.options).toEqual({ Farbe: "Blau" })
      expect(v.shown_options).toEqual({
        "de-DE": { Farbe: "Blau" },
        "nl-NL": { Kleur: "Blauw" },
      })
    })
    it("make two options that read the same a defect", () => {
      const i = inputs((r) => {
        addOption(r, "Finish")
        translate(r, "nl-NL", "opt_2", { title: " kleur" })
        translate(r, "nl-NL", "optval_9", { value: "Mat" })
      })
      expect(i.variants.map((v) => v.shown_options["nl-NL"])).toEqual([{}, {}])
      expect(Object.keys(i.variants[0].shown_options["de-DE"])).toEqual([
        "Farbe",
        "Finish",
      ])
      expect(check(i, "content.variant_options").status).toBe("failed")
    })
    it("make two base options with one title a defect", () => {
      const i = inputs((r) => addOption(r, "Farbe"))
      expect(i.variants[0].options).toEqual({})
      expect(check(i, "content.variant_options").status).toBe("blocked")
    })
  })

  it("refuses backorders", () => {
    const raw = validRaw()
    raw.product!.variants[0].allow_backorder = true
    const managed = evaluate(buildInputs(raw, [])).results.find(
      (r) => r.check_id === "inventory.managed"
    )
    expect(managed!.status).toBe("failed")
  })

  it("counts only categories the storefront can show", () => {
    const raw = validRaw()
    raw.product!.categories[0].is_active = false
    raw.product!.categories[1].is_internal = true
    expect(buildInputs(raw, []).category_ids).toEqual([])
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
            in_storefront_channel: true,
            fulfillment_set_type: "shipping",
            provider_enabled: true,
            price_type: "flat",
            prices: [price("4.95")],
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
    it.each<[string, Partial<RawValidation["shipping_options"][number]>]>([
      ["outside the sales channel", { in_storefront_channel: false }],
      ["for pickup", { fulfillment_set_type: "pickup" }],
      ["without a fulfilment set", { fulfillment_set_type: null }],
      ["of a disabled provider", { provider_enabled: false }],
      ["of an unknown provider", { provider_enabled: null }],
      ["with a calculated price", { price_type: "calculated" }],
      ["without a price", { prices: [] }],
      [
        "without an EUR price",
        { prices: [price(5, { currency_code: "usd" })] },
      ],
      ["priced for another market", { prices: [regionPrice(5, "reg_de")] }],
      ["with an unreadable price", { prices: [price("1.234")] }],
      [
        "with a conditional price only",
        {
          prices: [
            price(0, {
              rules_count: 1,
              rules: [
                { attribute: "item_total", operator: "gte", value: "50" },
              ],
            }),
          ],
        },
      ],
    ])("leaves out an option %s", (_, o) => {
      expect(options(o)).toEqual([])
    })
    it("accepts the region's own price and free shipping", () => {
      expect(options({ prices: [regionPrice(0, "reg_nl")] })).toHaveLength(1)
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

  it("includes variant thumbnails, which the cart shows", () => {
    const raw = validRaw()
    raw.product!.variants[1].thumbnail = "https://img.example.test/v.jpg"
    expect(imageUrls(raw)).toContain("https://img.example.test/v.jpg")
  })

  it("attests the hash the fixture has", () => {
    const raw = validRaw()
    expect(attested(raw)[0].catalogue_hash).toBe(
      buildInputs(raw, []).catalogue_hash
    )
  })
})
