import { describe, expect, it } from "vitest"
import { parseQuantity, toCartView } from "@/lib/cart"
import { toLocalImagePath } from "@/lib/catalogue-image"
import { cartFixture } from "./fixtures"

describe("toCartView", () => {
  it("shows backend totals as they are (no arithmetic)", () => {
    const view = toCartView(cartFixture)
    expect(view.total).toEqual({ amount: 25.01, currencyCode: "eur" })
    expect(view.subtotal).toEqual({ amount: 25, currencyCode: "eur" })
    expect(view.taxTotal).toEqual({ amount: 4.34, currencyCode: "eur" })
    expect(view.lines[0].lineTotal).toEqual({ amount: 25, currencyCode: "eur" })
    expect(view.itemCount).toBe(2)
    expect(view.hasShippingMethod).toBe(false)
  })

  it("uses product titles in the current locale when available", () => {
    const view = toCartView(
      cartFixture,
      {
        products: { prod_mug: "Becher" },
        variants: { variant_mug: "Standard" },
      },
      toLocalImagePath
    )
    expect(view.lines[0]).toMatchObject({
      title: "Becher",
      variantTitle: "Standard",
      image: "/demo/mug.svg",
    })
    expect(toCartView(cartFixture).lines[0].title).toBe("Mok")
  })

  it("keeps missing totals missing instead of computing them", () => {
    const view = toCartView({
      ...cartFixture,
      total: null,
      tax_total: undefined,
    })
    expect(view.total).toBeNull()
    expect(view.taxTotal).toBeNull()
  })
})

describe("parseQuantity", () => {
  it("accepts 1 to 10 only", () => {
    expect(parseQuantity("1")).toBe(1)
    expect(parseQuantity("10")).toBe(10)
    for (const bad of ["0", "11", "-1", "1.5", "", "abc", null, 3]) {
      expect(parseQuantity(bad), String(bad)).toBeNull()
    }
  })
})
