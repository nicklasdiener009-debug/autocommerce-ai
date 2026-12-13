// @ts-nocheck
import { parsePricingRuleSet, selectRuleSet } from ".."
import { rules } from "./fixtures"
import {
  BELOW_STORE_PRICE_CODE,
  PRICE_FLOOR_CART_FIELDS,
  evaluatePriceFloor,
} from "../../store-pricing/price-floor"

/** B139-03: kills surviving mutants of pricing/rules.ts and store-pricing/price-floor.ts. */
describe("rule set parsing", () => {
  it("accepts min equal to max and refuses a limit without currency", () => {
    expect(
      parsePricingRuleSet(rules({ min_price_minor: 500, max_price_minor: 500 }))
        .ok
    ).toBe(true)
    const noCurrency = rules({ min_price_minor: 500 })
    delete noCurrency.currency
    expect(parsePricingRuleSet(noCurrency)).toEqual({
      ok: false,
      issues: ["rules: currency is required when a price limit is set"],
    })
    const none = rules()
    delete none.currency
    delete none.min_price_minor
    delete none.max_price_minor
    expect(parsePricingRuleSet(none).ok).toBe(true)
  })
})

describe("selectRuleSet order independence", () => {
  it("picks the most specific rule set whichever comes first, and stays ambiguous only for equals", () => {
    const g = rules({ version: "g" })
    const st = rules({ version: "st", store_id: "s1" })
    const both = rules({ version: "both", store_id: "s1", market: "nl" })
    expect(selectRuleSet([both, g], "s1", "nl")).toEqual({ rules: both })
    expect(selectRuleSet([st, g], "s1", "nl")).toEqual({ rules: st })
    expect(selectRuleSet([both, st, g], "s1", "nl")).toEqual({ rules: both })
    expect(selectRuleSet([g, st, both], "s1", "nl")).toEqual({ rules: both })
    expect(
      selectRuleSet([st, rules({ version: "st2", store_id: "s1" })], "s1", "nl")
    ).toEqual({
      error: "rule_set_ambiguous",
    })
    expect(selectRuleSet([], "s1", "nl")).toEqual({ error: "rule_set_missing" })
  })
})

describe("price floor contract", () => {
  const line = {
    variant_id: "v1",
    quantity: 1,
    unit_price: 1000,
    adjustments: [],
  }
  it("exposes the stable refusal code and the exact cart fields the route reads", () => {
    expect(BELOW_STORE_PRICE_CODE).toBe("below_store_price")
    expect(PRICE_FLOOR_CART_FIELDS).toEqual([
      "sales_channel_id",
      "region_id",
      "items.variant_id",
      "items.quantity",
      "items.unit_price",
      "items.adjustments.amount",
      "shipping_methods.adjustments.amount",
    ])
  })
  it("a shipping discount only blocks store carts; other carts are left alone", () => {
    const base = {
      floors: new Map([["v1", 1000]]),
      lines: [line],
      shipping_adjustments: [500],
    }
    expect(evaluatePriceFloor({ ...base, store_cart: true })).toEqual({
      reason: "shipping_discount",
    })
    expect(evaluatePriceFloor({ ...base, store_cart: false })).toBeNull()
    expect(
      evaluatePriceFloor({
        ...base,
        store_cart: true,
        shipping_adjustments: [0, 0],
      })
    ).toBeNull()
  })
})
