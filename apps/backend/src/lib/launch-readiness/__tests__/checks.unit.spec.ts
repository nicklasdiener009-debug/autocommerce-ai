import { launchReadiness, readinessSummary } from "../checks"

const GOOD = {
  ORDER_LINK_SECRET: "x".repeat(32),
  LEGAL_SELLER_NAME: "Shop BV",
  LEGAL_SELLER_STREET: "Straat 1",
  LEGAL_SELLER_POSTAL_CODE: "1000AA",
  LEGAL_SELLER_CITY: "Amsterdam",
  LEGAL_SELLER_COUNTRY: "NL",
  LEGAL_SELLER_VAT_ID: "NL000000000B01",
  LEGAL_SELLER_REGISTRATION: "12345678",
  LEGAL_SELLER_EMAIL: "info@example.invalid",
  STRIPE_WEBHOOK_SECRET: "whsec_" + "a".repeat(10),
  MAIL_TRANSPORT: "smtp",
  DATA_RETENTION: "on",
}
const by = (e: Record<string, string>) =>
  Object.fromEntries(launchReadiness(e).map((c) => [c.id, c.status]))

describe("launchReadiness", () => {
  it("is ready with a full config", () => {
    const c = launchReadiness(GOOD)
    expect(readinessSummary(c)).toEqual({
      fail: 0,
      warn: 0,
      manual: 1,
      ready: true,
    })
  })
  it("fails everything missing in an empty env", () => {
    expect(by({})).toMatchObject({
      order_link_secret: "fail",
      legal_seller: "fail",
      stripe_webhook_secret: "fail",
      mail_transport: "fail",
      retention: "warn",
      stripe_test_mode: "ok",
    })
  })
  it("rejects a short order link secret", () => {
    expect(by({ ...GOOD, ORDER_LINK_SECRET: "short" }).order_link_secret).toBe(
      "fail"
    )
  })
  it("flags a live Stripe key anywhere", () => {
    const live = "sk_" + "live_" + "abc"
    expect(by({ ...GOOD, SOME_OTHER: live }).stripe_test_mode).toBe("fail")
  })
  it("never puts a secret value in the output", () => {
    const live = "sk_" + "live_" + "zzz"
    const text = JSON.stringify(
      launchReadiness({ ...GOOD, STRIPE_API_KEY: live })
    )
    expect(text).not.toContain(live)
    expect(text).not.toContain(GOOD.ORDER_LINK_SECRET)
    expect(text).not.toContain(GOOD.STRIPE_WEBHOOK_SECRET)
  })
  it("lists the refund webhook events with nl and en labels", () => {
    const w = launchReadiness(GOOD).find(
      (c) => c.id === "stripe_webhook_events"
    )!
    expect(w.detail.nl).toContain("refund.failed")
    expect(w.detail.en).toContain("charge.refund.updated")
    expect(w.label.nl).not.toBe(w.label.en)
  })
  it("reports ignored retention variables", () => {
    const r = launchReadiness({
      ...GOOD,
      RETENTION_CONTACT_EMAIL_DAYS: "5",
    }).find((c) => c.id === "retention")!
    expect(r.detail.en).toContain("RETENTION_CONTACT_EMAIL_DAYS")
  })
})
