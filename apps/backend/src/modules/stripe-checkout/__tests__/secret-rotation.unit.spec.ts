import Stripe from "stripe"
import { verifyStripeEventAny } from "../signature"
import { stripeOptionsFromEnv, createStripeClient } from "../client"
import { assertNoLiveStripeKeys } from "../guard"
import { signOrderLink, verifyOrderLink } from "../../../lib/order-link"
import { mailOptionsFromEnv } from "../../notifications/providers/email/options"

/** B138-02: secret rotation drills. Fake secrets are built by concatenation. */
const OLD = "whsec_" + "old".repeat(8)
const NEW = "whsec_" + "new".repeat(8)
const payload = JSON.stringify({
  id: "evt_rot_1",
  object: "event",
  type: "checkout.session.completed",
  livemode: false,
  data: { object: { id: "cs_test_1", object: "checkout.session" } },
})
const sign = (secret: string) =>
  Stripe.webhooks.generateTestHeaderString({ payload, secret })
const accepted = (
  hdr: string | undefined,
  secrets: Array<string | undefined>
) => {
  try {
    return verifyStripeEventAny(payload, hdr, secrets).id === "evt_rot_1"
  } catch {
    return false
  }
}

describe("webhook secret rollover (two active secrets)", () => {
  it("accepts events signed with either secret during rollover", () => {
    expect(accepted(sign(NEW), [NEW, OLD])).toBe(true)
    expect(accepted(sign(OLD), [NEW, OLD])).toBe(true)
  })

  it("accepts a header carrying both v1 signatures (Stripe rollover)", () => {
    const both = `${sign(OLD)},v1=${sign(NEW).split("v1=")[1]}`
    expect(accepted(both, [NEW])).toBe(true)
    expect(accepted(both, [OLD])).toBe(true)
  })

  it("drops no event: pre-rotation events verify after the new secret is added", () => {
    const inflight = sign(OLD)
    expect(accepted(inflight, [OLD])).toBe(true) // before
    expect(accepted(inflight, [NEW, OLD])).toBe(true) // rollover
    expect(accepted(inflight, [NEW])).toBe(false) // after the old one is removed
  })

  it("never accepts unsigned, wrongly signed, tampered or unconfigured", () => {
    const stranger = "whsec_" + "x".repeat(24)
    expect(accepted(undefined, [NEW, OLD])).toBe(false)
    expect(accepted("", [NEW, OLD])).toBe(false)
    expect(accepted(sign(stranger), [NEW, OLD])).toBe(false)
    expect(accepted(sign(OLD), [undefined, undefined])).toBe(false)
    expect(accepted(sign(OLD), ["", "  "])).toBe(false)
    expect(verifyStripeEventAny(payload, sign(OLD), [NEW, OLD], 300).id).toBe(
      "evt_rot_1"
    )
    expect(() =>
      verifyStripeEventAny(payload + " ", sign(OLD), [NEW, OLD])
    ).toThrow()
    expect(
      accepted([sign(OLD), sign(OLD)] as unknown as string, [NEW, OLD])
    ).toBe(false)
  })

  it("rejects an expired timestamp even with the right secret", () => {
    const old = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: NEW,
      timestamp: Math.floor(Date.now() / 1000) - 3600,
    })
    expect(accepted(old, [NEW, OLD])).toBe(false)
  })

  it("reads both secrets from the environment, previous optional", () => {
    const o = stripeOptionsFromEnv({
      STRIPE_WEBHOOK_SECRET: NEW,
      STRIPE_WEBHOOK_SECRET_PREVIOUS: OLD,
    })
    expect(o.webhookSecret).toBe(NEW)
    expect(o.webhookSecretPrevious).toBe(OLD)
    expect(
      stripeOptionsFromEnv({ STRIPE_WEBHOOK_SECRET: NEW }).webhookSecretPrevious
    ).toBeUndefined()
  })
})

describe("Stripe API key rotation", () => {
  const K1 = "sk_" + "test_" + "a".repeat(24)
  const K2 = "sk_" + "test_" + "b".repeat(24)
  it("uses the new key after a restart with new env, never the old client", () => {
    const c1 = createStripeClient(
      stripeOptionsFromEnv({ STRIPE_TEST_SECRET_KEY: K1 })
    )
    const c2 = createStripeClient(
      stripeOptionsFromEnv({ STRIPE_TEST_SECRET_KEY: K2 })
    )
    expect(c1).not.toBe(c2)
    expect(
      createStripeClient(stripeOptionsFromEnv({ STRIPE_TEST_SECRET_KEY: K2 }))
    ).toBe(c2)
  })
  it("refuses a live key as the new or as a leftover previous key", () => {
    const live = "sk_" + "live_" + "c".repeat(24)
    expect(() =>
      stripeOptionsFromEnv({ STRIPE_TEST_SECRET_KEY: live })
    ).toThrow()
    expect(() =>
      assertNoLiveStripeKeys({
        STRIPE_TEST_SECRET_KEY: K2,
        STRIPE_TEST_SECRET_KEY_PREVIOUS: live,
      })
    ).toThrow()
    expect(() =>
      assertNoLiveStripeKeys({ STRIPE_TEST_SECRET_KEY: K2 })
    ).not.toThrow()
  })
})

describe("ORDER_LINK_SECRET rotation drill", () => {
  const REF = "AbCdEfGhIjKlMnOpQrStUv"
  const A = "a".repeat(40)
  const B = "b".repeat(40)
  const NOW = 1_800_000_000
  const e = (c?: string, p?: string) =>
    ({
      ORDER_LINK_SECRET: c,
      ORDER_LINK_SECRET_PREVIOUS: p,
    }) as NodeJS.ProcessEnv
  it("stage by stage: issue, rotate, retire; a leak rotation kills old links", () => {
    const issued = signOrderLink(REF, NOW, e(A))!
    expect(verifyOrderLink(REF, issued, NOW, e(A))).toBe(true) // stage 0
    expect(verifyOrderLink(REF, issued, NOW, e(B, A))).toBe(true) // stage 1
    expect(
      verifyOrderLink(REF, signOrderLink(REF, NOW, e(B, A))!, NOW, e(B))
    ).toBe(true)
    expect(verifyOrderLink(REF, issued, NOW, e(B))).toBe(false) // stage 2 / leak
    expect(verifyOrderLink(REF, issued, NOW, e(undefined, A))).toBe(false) // previous alone
  })
})

describe("mail provider key rotation", () => {
  it("takes the new SMTP password and user from the environment on restart", () => {
    const base = { MAIL_TRANSPORT: "smtp", SMTP_HOST: "smtp.example.test" }
    const o1 = mailOptionsFromEnv({
      ...base,
      SMTP_PASSWORD: "p1" + "x".repeat(14),
    })
    const o2 = mailOptionsFromEnv({
      ...base,
      SMTP_PASSWORD: "p2" + "x".repeat(14),
    })
    expect(o1.smtp?.password).toMatch(/^p1/)
    expect(o2.smtp?.password).toMatch(/^p2/)
    expect(o2.smtp?.host).toBe("smtp.example.test")
  })
  it("an unset password yields no credential, not the old one", () => {
    expect(
      mailOptionsFromEnv({ MAIL_TRANSPORT: "smtp" }).smtp?.password
    ).toBeUndefined()
  })
})
