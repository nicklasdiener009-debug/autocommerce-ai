import { describe, expect, it } from "vitest"
import {
  CART_COOKIE,
  LOCALE_COOKIE,
  baseCookieOptions,
  isValidCartId,
  isValidOrderRef,
  orderCookieName,
} from "@/lib/cookies"

describe("cookies", () => {
  it("uses the contract names", () => {
    expect(CART_COOKIE).toBe("ac_cart")
    expect(LOCALE_COOKIE).toBe("ac_locale")
    expect(orderCookieName("AbCdEfGhIjKlMnOpQrStUv")).toBe(
      "ac_order_AbCdEfGhIjKlMnOpQrStUv"
    )
  })

  it("is httpOnly, SameSite=Lax and Secure in production", () => {
    expect(baseCookieOptions(true)).toEqual({
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      path: "/",
    })
    expect(baseCookieOptions(false).secure).toBe(false)
  })

  it("rejects malformed IDs and references", () => {
    expect(isValidCartId("cart_01JABC")).toBe(true)
    expect(isValidCartId("cart; Path=/")).toBe(false)
    expect(isValidOrderRef("short")).toBe(false)
    expect(isValidOrderRef("AbCdEfGhIjKlMnOpQrStUv")).toBe(true)
    expect(() => orderCookieName("../x")).toThrow()
  })
})
