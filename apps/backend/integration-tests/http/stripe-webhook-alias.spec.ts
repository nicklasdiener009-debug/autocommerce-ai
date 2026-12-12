import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, signedEvent, WEBHOOK_PATH } from "../helpers"

/**
 * B123-05: the Stripe webhook guard (signature at 300 s, event de-duplication,
 * orphan, amount and cart-binding checks) must run on every URL that reaches
 * Medusa's `/hooks/payment/:provider` route for our provider, not only on the
 * literal path. Medusa resolves `pp_<id>` and the percent-decoded id to the
 * same provider, so those aliases used to skip the guard.
 */

applyTestEnv()
jest.setTimeout(120 * 1000)

const ALIASES = [
  WEBHOOK_PATH,
  "/hooks/payment/pp_stripe-checkout_stripe-checkout",
  "/hooks/payment/stripe-checkout%5Fstripe-checkout",
  "/hooks/payment/pp%5Fstripe-checkout_stripe-checkout",
  `${WEBHOOK_PATH}/`,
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

    describe("Stripe webhook aliases (B123-05)", () => {
      it.each(ALIASES)(
        "%s: a forged or unsigned event is 400 invalid_signature",
        async (path) => {
          const forged = signedEvent(
            "checkout.session.completed",
            { id: "cs_test_alias" },
            { secret: "whsec_" + "wrong" }
          )
          const bad = await send(path, forged.payload, forged.header)
          expect(bad.status).toBe(400)
          expect(bad.data.code).toBe("invalid_signature")
          const unsigned = await send(path, forged.payload)
          expect(unsigned.status).toBe(400)
          expect(unsigned.data.code).toBe("invalid_signature")
        }
      )

      it("a signed event is claimed once across aliases (duplicate on the second path)", async () => {
        const ev = signedEvent("checkout.session.expired", {
          id: "cs_test_alias_dup",
        })
        const first = await send(ALIASES[1], ev.payload, ev.header)
        expect(first.status).toBe(200)
        const second = await send(WEBHOOK_PATH, ev.payload, ev.header)
        expect(second.status).toBe(200)
        expect(second.data).toEqual({ received: true, duplicate: true })
      })
    })
  },
})
