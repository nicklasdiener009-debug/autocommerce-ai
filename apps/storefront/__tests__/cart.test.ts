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

  it("MP-2C-04: subtotal is the VAT-inclusive item_total, so subtotal + shipping = total", () => {
    // Medusa 2.x, tax-inclusive NL price: item_subtotal / subtotal exclude VAT.
    const view = toCartView({
      ...cartFixture,
      item_total: 25,
      item_subtotal: 20.66,
      subtotal: 24.75,
      shipping_total: 4.95,
      tax_total: 5.2,
      total: 29.95,
    })
    expect(view.subtotal).toEqual({ amount: 25, currencyCode: "eur" })
    expect(
      Math.round((view.subtotal!.amount + view.shippingTotal!.amount) * 100)
    ).toBe(Math.round(view.total!.amount * 100))
  })

  it("falls back to item_subtotal when item_total is missing", () => {
    const view = toCartView({ ...cartFixture, item_total: undefined })
    expect(view.subtotal).toEqual({ amount: 25, currencyCode: "eur" })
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
