import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, signedEvent, WEBHOOK_PATH } from "../helpers"

/**
 * IR-W2-113 M1 (B125-08): the canonical path is the only URL served for our
 * provider; every other spelling Express routes to it (any case, `pp_`,
 * percent-encoding, trailing slash) gets 404 non_canonical_webhook_url and
 * emits nothing. B123-05: the Stripe webhook guard (signature at 300 s, event de-duplication,
 * orphan, amount and cart-binding checks) must run on every URL that reaches
 * Medusa's `/hooks/payment/:provider` route for our provider, not only on the
 * literal path. Medusa resolves `pp_<id>` and the percent-decoded id to the
 * same provider, so those aliases used to skip the guard.
 */

applyTestEnv()
jest.setTimeout(120 * 1000)

const ALIASES = [
  "/hooks/payment/pp_stripe-checkout_stripe-checkout",
  "/hooks/payment/stripe-checkout%5Fstripe-checkout",
  "/hooks/payment/pp%5Fstripe-checkout_stripe-checkout",
  `${WEBHOOK_PATH}/`,
  "/HOOKS/PAYMENT/stripe-checkout_stripe-checkout",
  "/hooks/Payment/pp_stripe-checkout_stripe-checkout",
]

medusaIntegrationTestRunner({
  env: {},
  testSuite: ({ api }) => {
    const ok = { validateStatus: () => true }
    const send = (path: string, payload: string, header?: string) =>
      api.post(path, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          ...(header ? { "stripe-signature": header } : {}),
        },
        transformRequest: [(d: unknown) => d],
      })

    describe("Stripe webhook aliases (B123-05, IR-W2-113)", () => {
      it("canonical path: a forged or unsigned event is 400 invalid_signature", async () => {
        const forged = signedEvent(
          "checkout.session.completed",
          { id: "cs_test_alias" },
          { secret: "whsec_" + "wrong" }
        )
        const bad = await send(WEBHOOK_PATH, forged.payload, forged.header)
        expect(bad.status).toBe(400)
        expect(bad.data.code).toBe("invalid_signature")
        const unsigned = await send(WEBHOOK_PATH, forged.payload)
        expect(unsigned.status).toBe(400)
        expect(unsigned.data.code).toBe("invalid_signature")
      })

      it.each(ALIASES)(
        "%s: forged, unsigned and signed events are all 404 non_canonical_webhook_url",
        async (path) => {
          const forged = signedEvent(
            "checkout.session.completed",
            { id: "cs_test_alias" },
            { secret: "whsec_" + "wrong" }
          )
          const signed = signedEvent("checkout.session.expired", {
            id: "cs_test_alias_signed",
          })
          for (const [payload, header] of [
            [forged.payload, forged.header],
            [forged.payload, undefined],
            [signed.payload, signed.header],
          ] as const) {
            const r = await send(path, payload, header)
            expect(r.status).toBe(404)
            expect(r.data.code).toBe("non_canonical_webhook_url")
          }
        }
      )

      it("an event sent to an alias is not claimed: the canonical path then processes it once", async () => {
        const ev = signedEvent("checkout.session.expired", {
          id: "cs_test_alias_dup",
        })
        const alias = await send(ALIASES[0], ev.payload, ev.header)
        expect(alias.status).toBe(404)
        const first = await send(WEBHOOK_PATH, ev.payload, ev.header)
        expect(first.status).toBe(200)
        expect(first.data.duplicate).toBeUndefined()
        const second = await send(WEBHOOK_PATH, ev.payload, ev.header)
        expect(second.status).toBe(200)
        expect(second.data).toEqual({ received: true, duplicate: true })
      })

      it("IR-W2-113 M2: a 150 KB signed event on the canonical path passes the real body parser stack (1 MB limit wins over core's)", async () => {
        const ev = signedEvent("checkout.session.expired", {
          id: "cs_test_alias_big",
          metadata: { pad: "x".repeat(150 * 1024) },
        } as any)
        expect(ev.payload.length).toBeGreaterThan(150 * 1024)
        const r = await send(WEBHOOK_PATH, ev.payload, ev.header)
        expect(r.status).toBe(200)
      })

      it("over 1 MB is 413 on the canonical path", async () => {
        const ev = signedEvent("checkout.session.expired", {
          id: "cs_test_alias_huge",
          metadata: { pad: "x".repeat(1024 * 1024 + 1024) },
        } as any)
        const r = await send(WEBHOOK_PATH, ev.payload, ev.header)
        expect(r.status).toBe(413)
      })
    })
  },
})
