import fc from "fast-check"
import { StoreLaunchError } from "../errors"
import {
  evaluateStoreSetup,
  isStorefrontUrl,
  minorToMajor,
  planPriceWrite,
  ruleValues,
  toMinorString,
  validateCreateInput,
  validatePrices,
  type ExistingListPrice,
  type StoreSetupSnapshot,
} from "../rules"

const bad = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(StoreLaunchError)
    expect((e as StoreLaunchError).code).toBe("invalid_request")
    expect((e as StoreLaunchError).status).toBe(400)
    return
  }
  throw new Error("expected invalid_request")
}

const CREATE = {
  name: "Store A",
  market: "nl",
  locales: ["nl-NL"],
  storefront_url: "https://a.example.test",
}

describe("validateCreateInput", () => {
  it("normalises valid input", () => {
    expect(
      validateCreateInput({
        ...CREATE,
        name: "  Store A ",
        locales: ["nl-NL", "de-DE"],
      })
    ).toEqual({
      name: "Store A",
      market: "nl",
      locales: ["de-DE", "nl-NL"],
      storefront_url: "https://a.example.test",
      stock_location_id: null,
    })
  })

  it.each([
    ["not an object", null],
    ["unknown field", { ...CREATE, publication_enabled: true }],
    ["empty name", { ...CREATE, name: "  " }],
    ["control char", { ...CREATE, name: "a\u0000b" }],
    ["long name", { ...CREATE, name: "x".repeat(121) }],
    ["market", { ...CREATE, market: "fr" }],
    ["no locales", { ...CREATE, locales: [] }],
    ["bad locale", { ...CREATE, locales: ["en-US"] }],
    ["repeated locale", { ...CREATE, locales: ["nl-NL", "nl-NL"] }],
    ["url", { ...CREATE, storefront_url: "ftp://a.example" }],
    ["stock location id", { ...CREATE, stock_location_id: "a b" }],
  ])("refuses %s", (_n, input) => bad(() => validateCreateInput(input)))
})

describe("isStorefrontUrl", () => {
  it.each([
    ["https://shop.example.nl/", true],
    ["http://localhost:8000", true],
    ["http://127.0.0.1:8000", true],
    ["http://shop.example.nl", false],
    ["https://user:pw@shop.example.nl", false],
    ["not a url", false],
    [42, false],
    ["https://" + "a".repeat(2050), false],
  ])("%s -> %s", (url, ok) => expect(isStorefrontUrl(url)).toBe(ok))
})

describe("money", () => {
  it("toMinorString accepts canonical integers only", () => {
    expect(toMinorString("2500")).toBe("2500")
    expect(toMinorString(2500)).toBe("2500")
    expect(toMinorString("0")).toBe("0")
    for (const v of ["025", "25.00", "-1", "", " 1", 1.5, -1, 2 ** 60, null])
      expect(toMinorString(v)).toBeNull()
  })

  it("minorToMajor is exact", () => {
    expect(minorToMajor("2500")).toBe(25)
    expect(minorToMajor("2550")).toBe(25.5)
    expect(minorToMajor("5")).toBe(0.05)
    expect(minorToMajor("99")).toBe(0.99)
    bad(() => minorToMajor("1.5"))
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10 ** 12 }), (n) => {
        const major = minorToMajor(String(n))
        expect(Math.round(major * 100)).toBe(n)
        expect(major.toFixed(2)).toBe((n / 100).toFixed(2))
      })
    )
  })
})

describe("validatePrices", () => {
  const P = { variant_id: "variant_1", amount: "2500", currency: "eur" }
  it("normalises rows", () => {
    expect(
      validatePrices([P, { ...P, amount: 2600, region_id: "reg_nl" }])
    ).toEqual([
      {
        variant_id: "variant_1",
        amount_minor: "2500",
        currency: "eur",
        region_id: null,
      },
      {
        variant_id: "variant_1",
        amount_minor: "2600",
        currency: "eur",
        region_id: "reg_nl",
      },
    ])
  })

  it.each([
    ["not an array", {}],
    ["empty", []],
    ["too many", Array.from({ length: 1001 }, () => P)],
    ["row not object", [1]],
    ["quantity tier", [{ ...P, min_quantity: 2 }]],
    ["other rule", [{ ...P, rules: { customer_group_id: "x" } }]],
    ["decimal", [{ ...P, amount: "25.00" }]],
    ["zero", [{ ...P, amount: 0 }]],
    ["currency", [{ ...P, currency: "EUR" }]],
    ["variant", [{ ...P, variant_id: "" }]],
    ["region", [{ ...P, region_id: 5 }]],
    ["repeat", [P, { ...P, amount: "1" }]],
  ])("refuses %s", (_n, input) => bad(() => validatePrices(input)))
})

describe("evaluateStoreSetup", () => {
  const NOW = new Date("2026-12-11T12:00:00Z")
  const OK: StoreSetupSnapshot = {
    sales_channel_id: "sc_a",
    channel: { id: "sc_a", is_disabled: false },
    key: {
      id: "apk_a",
      type: "publishable",
      revoked: false,
      channel_ids: ["sc_a"],
    },
    list: {
      id: "plist_a",
      type: "override",
      status: "active",
      starts_at: null,
      ends_at: null,
      rules: [{ attribute: "sales_channel_id", values: ["sc_a"] }],
    },
    stock_location_linked: true,
  }
  const with_ = (patch: Partial<StoreSetupSnapshot>) => ({ ...OK, ...patch })

  it("accepts a correct store", () => {
    expect(evaluateStoreSetup(OK, NOW)).toEqual([])
  })

  it.each<[string, StoreSetupSnapshot, string]>([
    ["no channel", with_({ channel: null }), "sales_channel_missing"],
    [
      "disabled channel",
      with_({ channel: { id: "sc_a", is_disabled: true } }),
      "sales_channel_disabled",
    ],
    ["no key", with_({ key: null }), "publishable_key_missing"],
    [
      "secret key",
      with_({ key: { ...OK.key!, type: "secret" } }),
      "publishable_key_not_publishable",
    ],
    [
      "revoked key",
      with_({ key: { ...OK.key!, revoked: true } }),
      "publishable_key_revoked",
    ],
    [
      "key with two channels",
      with_({ key: { ...OK.key!, channel_ids: ["sc_a", "sc_b"] } }),
      "publishable_key_other_channel",
    ],
    [
      "key with another channel",
      with_({ key: { ...OK.key!, channel_ids: ["sc_b"] } }),
      "publishable_key_other_channel",
    ],
    [
      "key without channel",
      with_({ key: { ...OK.key!, channel_ids: [] } }),
      "publishable_key_other_channel",
    ],
    ["no list", with_({ list: null }), "price_list_missing"],
    [
      "sale list",
      with_({ list: { ...OK.list!, type: "sale" } }),
      "price_list_not_override",
    ],
    [
      "draft list",
      with_({ list: { ...OK.list!, status: "draft" } }),
      "price_list_not_active",
    ],
    [
      "list not started",
      with_({ list: { ...OK.list!, starts_at: "2026-12-12T00:00:00Z" } }),
      "price_list_not_active",
    ],
    [
      "list ended",
      with_({
        list: { ...OK.list!, ends_at: new Date("2026-12-11T11:00:00Z") },
      }),
      "price_list_not_active",
    ],
    [
      "list without rule",
      with_({ list: { ...OK.list!, rules: [] } }),
      "price_list_rule_invalid",
    ],
    [
      "list with extra rule",
      with_({
        list: {
          ...OK.list!,
          rules: [
            ...OK.list!.rules,
            { attribute: "customer_group_id", values: ["g"] },
          ],
        },
      }),
      "price_list_rule_invalid",
    ],
    [
      "list rule for two channels",
      with_({
        list: {
          ...OK.list!,
          rules: [{ attribute: "sales_channel_id", values: ["sc_a", "sc_b"] }],
        },
      }),
      "price_list_rule_invalid",
    ],
    [
      "list rule for another channel",
      with_({
        list: {
          ...OK.list!,
          rules: [{ attribute: "sales_channel_id", values: ["sc_b"] }],
        },
      }),
      "price_list_rule_invalid",
    ],
    [
      "list rule on another attribute",
      with_({
        list: {
          ...OK.list!,
          rules: [{ attribute: "region_id", values: ["sc_a"] }],
        },
      }),
      "price_list_rule_invalid",
    ],
    [
      "no stock link",
      with_({ stock_location_linked: false }),
      "stock_location_link_missing",
    ],
  ])("%s", (_n, snapshot, problem) => {
    expect(evaluateStoreSetup(snapshot, NOW)).toEqual([problem])
  })

  it("ruleValues normalises Medusa values", () => {
    expect(ruleValues(["a"])).toEqual(["a"])
    expect(ruleValues("a")).toEqual(["a"])
    expect(ruleValues(null)).toEqual([])
    expect(ruleValues(undefined)).toEqual([])
  })
})

describe("planPriceWrite", () => {
  const sets = new Map([
    ["variant_1", "pset_1"],
    ["variant_2", "pset_2"],
  ])
  const row = (p: Partial<ExistingListPrice>): ExistingListPrice => ({
    id: "price_x",
    price_set_id: "pset_1",
    currency_code: "eur",
    min_quantity: null,
    max_quantity: null,
    rules: {},
    ...p,
  })

  it("creates new rows and updates matches by price set and region", () => {
    const plan = planPriceWrite(
      validatePrices([
        { variant_id: "variant_1", amount: "2500", currency: "eur" },
        {
          variant_id: "variant_1",
          amount: "2600",
          currency: "eur",
          region_id: "reg_nl",
        },
        { variant_id: "variant_2", amount: "999", currency: "eur" },
      ]),
      [
        row({ id: "price_base" }),
        row({ id: "price_de", rules: { region_id: "reg_de" } }),
      ],
      sets
    )
    expect(plan).toEqual({
      create: [
        {
          variant_id: "variant_1",
          currency_code: "eur",
          amount: 26,
          rules: { region_id: "reg_nl" },
        },
        { variant_id: "variant_2", currency_code: "eur", amount: 9.99 },
      ],
      update: [
        {
          id: "price_base",
          variant_id: "variant_1",
          currency_code: "eur",
          amount: 25,
        },
      ],
      foreign_row_ids: [],
    })
  })

  it("reports rows the list may not hold and never matches them", () => {
    const plan = planPriceWrite(
      validatePrices([
        { variant_id: "variant_1", amount: "2500", currency: "eur" },
      ]),
      [
        row({ id: "price_tier", min_quantity: 2 }),
        row({ id: "price_tier_max", max_quantity: 5 }),
        row({ id: "price_usd", currency_code: "usd" }),
        row({ id: "price_group", rules: { customer_group_id: "g" } }),
      ],
      sets
    )
    expect(plan.foreign_row_ids).toEqual([
      "price_tier",
      "price_tier_max",
      "price_usd",
      "price_group",
    ])
    expect(plan.update).toEqual([])
    expect(plan.create).toHaveLength(1)
  })

  it("refuses a variant without a price set", () => {
    bad(() =>
      planPriceWrite(
        validatePrices([
          { variant_id: "variant_9", amount: "1", currency: "eur" },
        ]),
        [],
        sets
      )
    )
  })
})
