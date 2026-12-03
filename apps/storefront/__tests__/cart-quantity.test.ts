import { describe, expect, it } from "vitest"
import { cartFixture } from "./fixtures"
import {
  canAddLineQuantity,
  isUnchangedOverLimitQuantity,
} from "@/lib/cart-quantity"

describe("cart line quantity limits", () => {
  it("counts existing quantities before accepting another add", () => {
    const items = cartFixture.items ?? []
    expect(canAddLineQuantity(items, "variant_mug", 8)).toBe(true)
    expect(canAddLineQuantity(items, "variant_mug", 9)).toBe(false)
    expect(canAddLineQuantity(items, "variant_mug", 10)).toBe(false)
  })

  it("sums duplicate variant lines and ignores other variants", () => {
    const items = [
      { variant_id: "variant_mug", quantity: 5 },
      { variant_id: "variant_mug", quantity: 5 },
      { variant_id: "variant_shirt", quantity: 10 },
    ]
    expect(canAddLineQuantity(items, "variant_mug", 1)).toBe(false)
    expect(canAddLineQuantity(items, "variant_shirt", 1)).toBe(false)
    expect(canAddLineQuantity(items, "variant_new", 10)).toBe(true)
  })

  it("allows an unchanged legacy over-limit line to remain visible while it can be reduced", () => {
    expect(isUnchangedOverLimitQuantity("13", 13)).toBe(true)
    expect(isUnchangedOverLimitQuantity("14", 13)).toBe(false)
    expect(isUnchangedOverLimitQuantity("10", 13)).toBe(false)
    expect(isUnchangedOverLimitQuantity("10", 10)).toBe(false)
  })
})
