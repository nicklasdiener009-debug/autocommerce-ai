import { assertNoLiveStripeKeys, assertStripeTestKey } from "../guard"
import { formatLog } from "../log"

describe("live-key guard", () => {
  it("accepts absent and test keys", () => {
    expect(() => assertStripeTestKey(undefined)).not.toThrow()
    expect(() => assertStripeTestKey("")).not.toThrow()
    expect(() => assertStripeTestKey("sk_test_abc")).not.toThrow()
    expect(() => assertStripeTestKey("rk_test_abc")).not.toThrow()
  })

  it.each(["sk_live_abc", "rk_live_abc", "pk_test_abc", "whatever"])(
    "refuses %s",
    (key) => {
      expect(() => assertStripeTestKey(key)).toThrow(/TEST mode only/)
    }
  )

  it("never echoes the key value", () => {
    try {
      assertStripeTestKey("sk_live_SECRET_VALUE")
    } catch (e) {
      expect(String(e)).not.toContain("SECRET_VALUE")
      expect(String(e)).toContain("STRIPE_TEST_SECRET_KEY")
    }
  })

  it("scans every variable for a live secret", () => {
    expect(() =>
      assertNoLiveStripeKeys({ SOMETHING_ELSE: "sk_live_x" })
    ).toThrow(/SOMETHING_ELSE/)
    expect(() =>
      assertNoLiveStripeKeys({ STRIPE_SECRET_KEY: "sk_live_x" })
    ).toThrow()
    expect(() =>
      assertNoLiveStripeKeys({ STRIPE_TEST_SECRET_KEY: "sk_test_x" })
    ).not.toThrow()
  })

  it("medusa-config.ts refuses to load with a live key", () => {
    const before = process.env.STRIPE_TEST_SECRET_KEY
    process.env.STRIPE_TEST_SECRET_KEY = "sk_live_unit_test"
    try {
      jest.isolateModules(() => {
        expect(() => require("../../../../medusa-config")).toThrow(
          /TEST mode only/
        )
      })
    } finally {
      if (before === undefined) {
        delete process.env.STRIPE_TEST_SECRET_KEY
      } else {
        process.env.STRIPE_TEST_SECRET_KEY = before
      }
    }
  })
})

describe("formatLog", () => {
  it("keeps identifiers and redacts anything else", () => {
    const line = formatLog("x", "evt", {
      event_id: "evt_1",
      email: "a@example.com",
      key: "sk_test_abc",
      secret: "whsec_abc",
      addr: "Teststraat 1",
      missing: undefined,
    })
    expect(line).toBe(
      "[x] evt event_id=evt_1 email=[redacted] key=[redacted] secret=[redacted] addr=[redacted]"
    )
  })
})
