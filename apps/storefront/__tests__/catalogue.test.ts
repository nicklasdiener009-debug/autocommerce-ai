import { describe, expect, it } from "vitest"
import {
  defaultSelection,
  findVariant,
  toProductView,
  toProductViews,
} from "@/lib/catalogue"
import { toLocalImagePath } from "@/lib/catalogue-image"
import type { StoreProduct } from "@/lib/medusa/types"
import { mugProduct, shirtProduct } from "./fixtures"

describe("toProductView", () => {
  it("maps a displayable product with backend prices", () => {
    const view = toProductView(mugProduct)!
    expect(view.title).toBe("Mok")
    expect(view.images).toEqual(["/demo/mug.svg"])
    expect(view.variants[0]).toMatchObject({
      id: "variant_mug",
      available: true,
    })
    expect(view.fromPrice).toEqual({ amount: 12.5, currencyCode: "eur" })
  })

  it("marks a variant with zero inventory as unavailable", () => {
    const view = toProductView(shirtProduct)!
    expect(view.variants.find((v) => v.id === "variant_s_red")?.available).toBe(
      false
    )
    expect(
      view.variants.find((v) => v.id === "variant_m_blue")?.available
    ).toBe(true)
    expect(view.available).toBe(true)
  })

  it.each<[string, Partial<StoreProduct>]>([
    ["no title in the locale", { title: null }],
    ["no description in the locale", { description: "  " }],
    ["no local image", { thumbnail: "https://example.com/x.png", images: [] }],
    ["no variants", { variants: [] }],
  ])("hides a product with %s", (_, patch) => {
    expect(toProductView({ ...mugProduct, ...patch })).toBeNull()
  })

  it("hides a product when a variant has no SKU or no price", () => {
    const variant = mugProduct.variants![0]
    expect(
      toProductView({ ...mugProduct, variants: [{ ...variant, sku: null }] })
    ).toBeNull()
    expect(
      toProductView({
        ...mugProduct,
        variants: [{ ...variant, calculated_price: null }],
      })
    ).toBeNull()
  })

  it("filters a list without inventing products", () => {
    expect(
      toProductViews([mugProduct, { ...shirtProduct, title: "" }]).map(
        (p) => p.handle
      )
    ).toEqual(["demo-mug"])
    expect(toProductViews([])).toEqual([])
  })
})

describe("images", () => {
  it("only allows the storefront's own /demo/*.svg placeholders", () => {
    expect(toLocalImagePath("/demo/mug.svg")).toBe("/demo/mug.svg")
    expect(toLocalImagePath("http://localhost:8000/demo/cap.svg")).toBe(
      "/demo/cap.svg"
    )
    expect(toLocalImagePath("https://cdn.example.com/photo.jpg")).toBeNull()
    expect(toLocalImagePath("/demo/../secret.svg")).toBeNull()
    expect(toLocalImagePath(null)).toBeNull()
  })
})

describe("variant selection", () => {
  const view = toProductView(shirtProduct)!

  it("defaults to the first available variant", () => {
    expect(defaultSelection(view)).toEqual({
      opt_size: "M",
      opt_colour: "Blauw",
    })
  })

  it("finds the variant for a full selection, or none", () => {
    expect(findVariant(view, { opt_size: "S", opt_colour: "Rood" })?.id).toBe(
      "variant_s_red"
    )
    expect(findVariant(view, { opt_size: "S", opt_colour: "Blauw" })).toBeNull()
    expect(findVariant(view, { opt_size: "S" })).toBeNull()
  })

  it("defaults only to inventory-managed, in-stock variants", () => {
    const [smallRed, mediumBlue] = shirtProduct.variants!
    const smallBlue = {
      ...mediumBlue,
      id: "variant_s_blue",
      title: "S / Blauw",
      sku: "DEMO-TS-S-B",
      inventory_quantity: 2,
      options: [smallRed.options![0], mediumBlue.options![1]],
    }
    expect(
      toProductView({
        ...shirtProduct,
        variants: [smallBlue, { ...smallRed, manage_inventory: false }],
      })
    ).toBeNull()
    const product = toProductView({
      ...shirtProduct,
      variants: [
        smallRed,
        { ...mediumBlue, allow_backorder: true, inventory_quantity: 0 },
        smallBlue,
      ],
    })!

    expect(product.variants.map((variant) => variant.available)).toEqual([
      false,
      false,
      true,
    ])
    const selection = defaultSelection(product)
    expect(selection).toEqual({ opt_size: "S", opt_colour: "Blauw" })
    expect(findVariant(product, selection)?.id).toBe("variant_s_blue")
  })
})

describe("image alt text (F-16)", () => {
  it("uses metadata.alt per image and falls back to the product title", () => {
    const view = toProductView({
      ...mugProduct,
      thumbnail: null,
      images: [
        {
          id: "a",
          url: "http://localhost:8000/demo/mug.svg",
          metadata: { alt: " Blue mug " },
        },
        { id: "b", url: "http://localhost:8000/demo/two.svg", metadata: {} },
        {
          id: "c",
          url: "http://localhost:8000/demo/three.svg",
          metadata: { alt: 5 },
        },
      ],
    })
    expect(view?.imageAlts).toEqual(["Blue mug", view?.title, view?.title])
  })
})
