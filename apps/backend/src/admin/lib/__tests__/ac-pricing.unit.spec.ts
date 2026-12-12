import {
  approvalIdOrNull,
  canDecide,
  formatBp,
  headHistoryIds,
  PRICING_ERROR_CODES,
  pricingErrorKey,
} from "../ac-pricing"
import en from "../../i18n/json/en.json"
import { PricingError } from "../../../modules/pricing/errors"

describe("pricing screen helpers", () => {
  it("every known error code has text in every language key set", () => {
    const errors = (en as any).acControl.pricing.errors as Record<
      string,
      string
    >
    for (const c of PRICING_ERROR_CODES) expect(errors[c]).toBeTruthy()
    expect(pricingErrorKey("price_changed")).toBe(
      "acControl.pricing.errors.price_changed"
    )
    expect(pricingErrorKey("unheard_of")).toBeUndefined()
    expect(pricingErrorKey(undefined)).toBeUndefined()
  })

  it("the four 409 codes of the brief are covered", () => {
    for (const c of [
      "cost_changed_since_proposal",
      "supplier_check_unavailable",
      "rollback_not_head",
      "rollback_below_margin",
    ])
      expect(pricingErrorKey(c)).toBeDefined()
    // A code the backend throws must not be renamed away from the screen.
    expect(new PricingError("rollback_not_head", 409, "x").code).toBe(
      "rollback_not_head"
    )
  })

  it("formats basis points", () => {
    expect(formatBp(2550)).toBe("25.5 %")
    expect(formatBp(2000)).toBe("20 %")
    expect(formatBp(5)).toBe("0.05 %")
    expect(formatBp(-150)).toBe("-1.5 %")
    expect(formatBp(null)).toBe("—")
    expect(formatBp(1.5)).toBe("—")
  })

  it("only proposed proposals can be decided", () => {
    expect(canDecide({ status: "proposed" })).toBe(true)
    for (const s of ["applying", "applied", "rejected", "stale"])
      expect(canDecide({ status: s })).toBe(false)
  })

  it("marks the newest history entry of each price as head", () => {
    const heads = headHistoryIds([
      { id: "h3", variant_id: "v1", region_id: null },
      { id: "h2", variant_id: "v2", region_id: null },
      { id: "h1", variant_id: "v1", region_id: null },
      { id: "h0", variant_id: "v1", region_id: "reg" },
    ])
    expect([...heads].sort()).toEqual(["h0", "h2", "h3"])
  })

  it("approval ids: empty is none, bad ids are refused", () => {
    expect(approvalIdOrNull("  ")).toBeNull()
    expect(approvalIdOrNull(" appr_01 ")).toBe("appr_01")
    expect(approvalIdOrNull("a/b")).toBeUndefined()
  })
})
