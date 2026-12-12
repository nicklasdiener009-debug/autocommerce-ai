import { verifyOrderAccess } from "../identity"
import {
  assertPiiHashSecret,
  emailHash,
  PII_HASH_PLACEHOLDER,
  PiiHashSecretError,
  piiHashSecret,
  senderMatchesOrder,
} from "../sender"

describe("sender e-mail hash (5.4 amendment)", () => {
  it("hashes trimmed, lower-cased addresses and never returns the address", () => {
    const h = emailHash("  Ann@Example.COM ")
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(h).toBe(emailHash("ann@example.com"))
    expect(h).not.toContain("ann")
    expect(emailHash("")).toBeNull()
    expect(emailHash("not-an-address")).toBeNull()
    expect(emailHash(null)).toBeNull()
  })

  it("matches only when both sides are known", () => {
    const a = emailHash("a@x.nl")
    const b = emailHash("b@x.nl")
    expect(senderMatchesOrder(a, a)).toBe(true)
    expect(senderMatchesOrder(a, b)).toBe(false)
    expect(senderMatchesOrder(null, a)).toBeNull()
    expect(senderMatchesOrder(a, null)).toBeNull()
  })

  it("a verified order carries the hash of its e-mail, or null", async () => {
    const deps = (email?: string | null) => ({
      resolveAccess: async () => "cart_1",
      orderForCart: async () => ({
        order_id: "order_1",
        sales_channel_id: "sc_1",
        email,
      }),
    })
    expect(
      await verifyOrderAccess(
        deps("A@x.nl"),
        { order_ref: "r", token: "t" },
        "sc_1"
      )
    ).toEqual({
      verified: true,
      order_id: "order_1",
      order_email_hash: emailHash("a@x.nl"),
    })
    expect(
      await verifyOrderAccess(deps(), { order_ref: "r", token: "t" }, "sc_1")
    ).toMatchObject({ verified: true, order_email_hash: null })
  })
})

describe("PII hash key (IR-W2-27 M1)", () => {
  it("is keyed: another secret gives another hash", () => {
    expect(emailHash("a@x.nl", "k".repeat(16))).not.toBe(
      emailHash("a@x.nl", "j".repeat(16))
    )
  })

  it("production refuses a missing, short or placeholder secret", () => {
    for (const v of [undefined, "", "short", PII_HASH_PLACEHOLDER])
      expect(() =>
        assertPiiHashSecret({ NODE_ENV: "production", PII_HASH_SECRET: v })
      ).toThrow(PiiHashSecretError)
    expect(() => assertPiiHashSecret({ AC_ENVIRONMENT: "production" })).toThrow(
      PiiHashSecretError
    )
    expect(() =>
      assertPiiHashSecret({
        NODE_ENV: "production",
        PII_HASH_SECRET: "a-private-value-of-32-characters",
      })
    ).not.toThrow()
  })

  it("outside production a missing secret falls back to a development key", () => {
    expect(piiHashSecret({ NODE_ENV: "test" })).toBeTruthy()
    expect(() => assertPiiHashSecret({ NODE_ENV: "development" })).not.toThrow()
  })
})
