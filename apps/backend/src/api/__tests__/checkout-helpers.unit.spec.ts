import {
  hashAccessToken,
  newAccessToken,
  newOrderRef,
  tokenMatches,
  ORDER_REF_PATTERN,
} from "../../modules/order-access/service"
import {
  addressProblem,
  postalCodeValid,
  sameAddress,
} from "../store/ac/validation"
import { FixedWindowLimiter, maskEmail } from "../store/ac/order-status"

describe("order access tokens", () => {
  it("token is 32 random bytes base64url; ref is 16 bytes", () => {
    const t = newAccessToken()
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(Buffer.from(t, "base64url")).toHaveLength(32)
    expect(newOrderRef()).toMatch(ORDER_REF_PATTERN)
    expect(newAccessToken()).not.toBe(t)
  })

  it("stores SHA-256 and compares in constant time", () => {
    const t = newAccessToken()
    const h = hashAccessToken(t)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(tokenMatches(t, h)).toBe(true)
    expect(tokenMatches(t + "x", h)).toBe(false)
    expect(tokenMatches("", h)).toBe(false)
    expect(tokenMatches(undefined, h)).toBe(false)
    expect(tokenMatches(t, "not-a-hash")).toBe(false)
    expect(tokenMatches(h, h)).toBe(false)
  })

  it("uses crypto.timingSafeEqual", () => {
    const crypto = require("node:crypto")
    const spy = jest.spyOn(crypto, "timingSafeEqual")
    const t = newAccessToken()
    tokenMatches(t, hashAccessToken(t))
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe("address validation", () => {
  const nl = {
    first_name: "A",
    last_name: "B",
    address_1: "Straat 1",
    postal_code: "1011 AB",
    city: "Amsterdam",
    country_code: "nl",
  }
  it("accepts a complete address in the market country", () => {
    expect(addressProblem(nl, "nl")).toBeNull()
  })
  it("codes", () => {
    expect(addressProblem(null, "nl")?.code).toBe("missing_field")
    expect(addressProblem({ ...nl, city: " " }, "nl")?.code).toBe(
      "missing_field"
    )
    expect(addressProblem({ ...nl, country_code: "de" }, "nl")?.code).toBe(
      "unsupported_country"
    )
    expect(addressProblem({ ...nl, postal_code: "99999" }, "nl")?.code).toBe(
      "invalid_address"
    )
    expect(addressProblem({ ...nl, city: "<script>" }, "nl")?.code).toBe(
      "invalid_address"
    )
  })
  it("postal codes", () => {
    expect(postalCodeValid("nl", "1011AB")).toBe(true)
    expect(postalCodeValid("nl", "0111 AB")).toBe(false)
    expect(postalCodeValid("de", "10115")).toBe(true)
    expect(postalCodeValid("de", "1011")).toBe(false)
    expect(postalCodeValid("fr", "75001")).toBe(false)
  })
  it("billing must equal shipping", () => {
    expect(sameAddress(nl, { ...nl, city: "amsterdam " })).toBe(true)
    expect(sameAddress(nl, { ...nl, city: "Utrecht" })).toBe(false)
    expect(sameAddress(nl, null)).toBe(false)
  })
})

describe("status helpers", () => {
  it("masks email", () => {
    expect(maskEmail("guest.tester@example.com")).toBe("g***@example.com")
    expect(maskEmail(null)).toBeNull()
    expect(maskEmail("nope")).toBeNull()
  })
  it("fixed-window limiter", () => {
    let now = 0
    const l = new FixedWindowLimiter(2, 1000, () => now)
    expect([l.allow("a"), l.allow("a"), l.allow("a"), l.allow("b")]).toEqual([
      true,
      true,
      false,
      true,
    ])
    now = 1000
    expect(l.allow("a")).toBe(true)
  })
})
