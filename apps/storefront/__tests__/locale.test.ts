import { describe, expect, it } from "vitest"
import { existsSync, readdirSync } from "node:fs"
import {
  isLocale,
  localeFromAcceptLanguage,
  localeTag,
  locales,
  marketCountry,
  switchLocalePath,
} from "@/i18n/config"

describe("locales and markets", () => {
  it("supports exactly nl and de, 1:1 with the NL and DE markets", () => {
    expect(locales).toEqual(["nl", "de"])
    expect(localeTag).toEqual({ nl: "nl-NL", de: "de-DE" })
    expect(marketCountry).toEqual({ nl: "nl", de: "de" })
    expect(isLocale("nl")).toBe(true)
    expect(isLocale("en")).toBe(false)
    expect(isLocale(undefined)).toBe(false)
  })

  it("pre-selects from Accept-Language by quality, else null", () => {
    expect(localeFromAcceptLanguage("de-DE,de;q=0.9,en;q=0.8")).toBe("de")
    expect(localeFromAcceptLanguage("en-US,en;q=0.9,nl;q=0.5,de;q=0.4")).toBe(
      "nl"
    )
    expect(localeFromAcceptLanguage("fr;q=1, de;q=0.2, nl;q=0.7")).toBe("nl")
    expect(localeFromAcceptLanguage("en-GB")).toBeNull()
    expect(localeFromAcceptLanguage("nl;q=0")).toBeNull()
    expect(localeFromAcceptLanguage(null)).toBeNull()
  })
})

describe("locale switching", () => {
  it("keeps the product page and the query string", () => {
    expect(switchLocalePath("/nl/products/demo-mug", "de")).toBe(
      "/de/products/demo-mug"
    )
    expect(switchLocalePath("/de/cart", "nl")).toBe("/nl/cart")
    expect(switchLocalePath("/nl/checkout/return?ref=abc", "de")).toBe(
      "/de/checkout/return?ref=abc"
    )
    expect(switchLocalePath("/nl", "de")).toBe("/de")
    expect(switchLocalePath("/", "de")).toBe("/de")
  })

  it("refuses anything that is not a local store path (no open redirect)", () => {
    expect(switchLocalePath("https://evil.example/nl", "de")).toBeNull()
    expect(switchLocalePath("//evil.example/nl", "de")).toBeNull()
    expect(switchLocalePath("/\\evil.example", "de")).toBeNull()
    expect(switchLocalePath("/en/products/x", "de")).toBeNull()
    expect(switchLocalePath("products", "de")).toBeNull()
  })
})

describe("routing layout", () => {
  const app = new URL("../app/", import.meta.url)

  it("serves every shop page under the [locale] segment", () => {
    const top = readdirSync(app).filter((name) => !name.includes("."))
    expect(top.sort()).toEqual(["(chooser)", "[locale]", "switch-market"])
    for (const page of [
      "page.tsx",
      "products/[handle]/page.tsx",
      "cart/page.tsx",
      "checkout/page.tsx",
      "checkout/return/page.tsx",
      "checkout/cancelled/page.tsx",
      "order/[ref]/page.tsx",
      "not-found.tsx",
      "error.tsx",
    ]) {
      expect(existsSync(new URL(`[locale]/${page}`, app)), page).toBe(true)
    }
  })

  it("has a market chooser at / and a global 404", () => {
    expect(existsSync(new URL("(chooser)/page.tsx", app))).toBe(true)
    expect(existsSync(new URL("global-not-found.tsx", app))).toBe(true)
  })
})
