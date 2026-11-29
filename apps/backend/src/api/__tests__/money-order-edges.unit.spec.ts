import type Stripe from "stripe"
import * as oldBinding from "../store/ac/cart-binding"
import * as oldConstants from "../store/ac/constants"
import * as binding from "../../lib/checkout/cart-binding"
import * as constants from "../../lib/checkout/constants"
import { reuseCandidate, reuseRefusal } from "../store/ac/session-reuse"
import {
  mapStripeEvent,
  checkoutOutcome,
} from "../../modules/stripe-checkout/webhook"
import OrderAccessModuleService, {
  hashAccessToken,
} from "../../modules/order-access/service"

/**
 * R-032 (PROMPT-004 AG-004-02): edge inputs on the money and order paths
 * that the main suites do not reach: missing Medusa relations, missing
 * Stripe metadata, malformed access requests, and the moved-module shims
 * other code still imports (code review AG7-13).
 */

describe("moved-module shims (AG7-13)", () => {
  it("api/store/ac/cart-binding re-exports the lib/checkout implementation", () => {
    for (const k of [
      "BINDING_VERSION",
      "BINDING_CART_FIELDS",
      "bindingPayload",
      "bindingHash",
      "loadBindingCart",
      "compareBinding",
      "verifyBinding",
      "UNRECONCILED_EVENT",
      "flagAttention",
    ] as const) {
      expect((oldBinding as any)[k]).toBe((binding as any)[k])
    }
  })

  it("api/store/ac/constants re-exports the lib/checkout constants", () => {
    for (const k of [
      "STRIPE_CHECKOUT_PROVIDER_ID",
      "MARKET_LOCALE",
      "CART_ID_PATTERN",
      "cartLockKey",
    ] as const) {
      expect((oldConstants as any)[k]).toBe((constants as any)[k])
    }
  })
})

describe("binding payload with missing relations", () => {
  it("a cart without items or shipping methods still hashes deterministically", () => {
    const a = binding.bindingHash({ id: "cart_1" })
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(
      binding.bindingHash({ id: "cart_1", items: [], shipping_methods: [] })
    ).toBe(a)
    expect(binding.bindingPayload(null)[1]).toBe("")
  })

  it("identical lines sort stably and adding one changes the hash", () => {
    const line = { variant_id: "variant_1", quantity: 1, unit_price: 10 }
    const two = { id: "cart_1", items: [line, { ...line }] }
    const three = { id: "cart_1", items: [line, { ...line }, { ...line }] }
    expect(binding.bindingHash(two)).toBe(
      binding.bindingHash({ ...two, items: [{ ...line }, line] })
    )
    expect(binding.bindingHash(three)).not.toBe(binding.bindingHash(two))
  })
})

describe("session reuse with missing data", () => {
  it("a cart without a payment collection has no reuse candidate", () => {
    expect(reuseCandidate(null, 1000, "R".repeat(22))).toBeUndefined()
    expect(
      reuseCandidate({ payment_collection: {} }, 1000, "R".repeat(22))
    ).toBeUndefined()
  })

  it("an open session without metadata is never reused", () => {
    const ps = {
      id: "payses_1",
      data: {
        checkout_session_id: "cs_1",
        amount_cents: 1000,
        order_ref: "R".repeat(22),
      },
    }
    const cs = {
      id: "cs_1",
      status: "open",
      livemode: false,
      mode: "payment",
      currency: "eur",
      amount_total: 1000,
      metadata: null,
      expires_at: 10_000,
    } as unknown as Stripe.Checkout.Session
    expect(
      reuseRefusal(ps, cs, {
        totalCents: 1000,
        orderRef: "R".repeat(22),
        nowSeconds: 0,
      })
    ).toBe("metadata_mismatch")
  })
})

describe("webhook mapping without metadata", () => {
  const ev = (obj: Record<string, unknown>) =>
    ({
      id: "evt_1",
      type: "checkout.session.completed",
      livemode: false,
      data: {
        object: {
          id: "cs_1",
          object: "checkout.session",
          mode: "payment",
          livemode: false,
          payment_status: "paid",
          currency: "eur",
          amount_total: 1000,
          ...obj,
        },
      },
    }) as unknown as Stripe.Event

  it("a session without metadata cannot be matched to a payment session", () => {
    expect(
      mapStripeEvent(ev({ metadata: null, client_reference_id: null }))
    ).toEqual({
      action: "not_supported",
      reason: "missing_session_id",
      session_id: undefined,
      order_ref: undefined,
      checkout_session_id: "cs_1",
    })
  })

  it("order_ref falls back to client_reference_id", () => {
    expect(
      mapStripeEvent(
        ev({
          metadata: { session_id: "payses_1" },
          client_reference_id: "ref_1",
        })
      ).order_ref
    ).toBe("ref_1")
  })

  it("checkoutOutcome without metadata is an error, never a capture", () => {
    expect(
      checkoutOutcome(
        { status: "complete", payment_status: "paid", livemode: false } as any,
        {
          session_id: "payses_1",
          amount_cents: 1000,
        }
      )
    ).toBe("error")
  })
})

describe("guest order access edge inputs", () => {
  const svc = (rows: any[]) => {
    const s: any = Object.create(OrderAccessModuleService.prototype)
    s.listOrderAccesses = async (f: any) =>
      rows.filter((r) => r.order_ref === f.order_ref)
    return s as OrderAccessModuleService
  }

  it("a malformed ref with a non-string token is refused without throwing", async () => {
    expect(await svc([]).resolveAccess("short", { t: 1 })).toBeNull()
  })

  it("a record without a stored hash never matches, even an empty token", async () => {
    const ref = "AbCdEfGhIjKlMnOpQrStUv"
    const s = svc([
      { id: "oa_1", cart_id: "cart_1", order_ref: ref, token_hash: null },
    ])
    expect(await s.resolveAccess(ref, "")).toBeNull()
    expect(await s.resolveAccess(ref, "0".repeat(64))).toBeNull()
    const ok = svc([
      {
        id: "oa_1",
        cart_id: "cart_1",
        order_ref: ref,
        token_hash: hashAccessToken("good"),
      },
    ])
    expect(await ok.resolveAccess(ref, "good")).toBe("cart_1")
  })
})
