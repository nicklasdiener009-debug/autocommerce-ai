import {
  bindingHash,
  bindingPayload,
  compareBinding,
  flagAttention,
  UNRECONCILED_EVENT,
  verifyBinding,
} from "../store/ac/cart-binding"
import {
  REUSE_MARGIN_SECONDS,
  reuseCandidate,
  reuseRefusal,
} from "../store/ac/session-reuse"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../store/ac/constants"

const address = {
  first_name: "Testa",
  last_name: "Klant",
  address_1: "Teststraat 1",
  address_2: null,
  postal_code: "1011 AB",
  city: "Amsterdam",
  country_code: "nl",
}

const cart = () => ({
  id: "cart_01TEST",
  region_id: "reg_1",
  sales_channel_id: "sc_1",
  currency_code: "eur",
  email: "guest.tester@example.com",
  total: 25.9,
  tax_total: 4.49,
  shipping_total: 0,
  items: [
    { variant_id: "variant_b", quantity: 1, unit_price: 5 },
    { variant_id: "variant_a", quantity: 2, unit_price: "10.45" },
  ],
  shipping_methods: [{ shipping_option_id: "so_1", amount: 0 }],
  shipping_address: { ...address },
  billing_address: { ...address },
})

describe("cart binding (AG6-03)", () => {
  it("is a stable SHA-256 independent of line order", () => {
    const a = cart()
    const b = cart()
    b.items.reverse()
    expect(bindingHash(a)).toMatch(/^[0-9a-f]{64}$/)
    expect(bindingHash(a)).toBe(bindingHash(b))
    expect(bindingHash(a)).toBe(bindingHash(cart()))
  })

  it("uses cents, not floating point", () => {
    const p = JSON.stringify(bindingPayload(cart()))
    expect(p).toContain('"1045"')
    expect(p).toContain('"2590"')
    expect(p).not.toContain("10.45")
  })

  it.each([
    ["email", (c: any) => (c.email = "other@example.com")],
    ["email case", (c: any) => (c.email = "Guest.tester@example.com")],
    [
      "shipping street",
      (c: any) => (c.shipping_address.address_1 = "Elders 2"),
    ],
    ["billing name", (c: any) => (c.billing_address.last_name = "Ander")],
    ["phone added", (c: any) => (c.shipping_address.phone = "0612345678")],
    ["quantity", (c: any) => (c.items[0].quantity = 2)],
    ["variant", (c: any) => (c.items[0].variant_id = "variant_c")],
    ["unit price", (c: any) => (c.items[0].unit_price = 5.01)],
    [
      "shipping option",
      (c: any) => (c.shipping_methods[0].shipping_option_id = "so_2"),
    ],
    ["region", (c: any) => (c.region_id = "reg_2")],
    ["tax total", (c: any) => (c.tax_total = 4.5)],
  ])("changes when the %s changes, even with the same total", (_n, edit) => {
    const c = cart()
    edit(c)
    expect(bindingHash(c)).not.toBe(bindingHash(cart()))
  })

  it("compareBinding: ok, changed, other session, unbound and missing fail closed", () => {
    const h = bindingHash(cart())
    const rec = { binding_hash: h, bound_session_id: "payses_1" }
    expect(compareBinding(rec, "payses_1", h)).toEqual({ ok: true })
    expect(compareBinding(rec, "payses_1", "0".repeat(64))).toEqual({
      ok: false,
      reason: "changed",
    })
    expect(compareBinding(rec, "payses_2", h)).toEqual({
      ok: false,
      reason: "other_session",
    })
    expect(compareBinding(rec, undefined, h).ok).toBe(false)
    expect(
      compareBinding(
        { binding_hash: null, bound_session_id: null },
        "payses_1",
        h
      )
    ).toEqual({ ok: false, reason: "unbound" })
    expect(compareBinding(null, "payses_1", h)).toEqual({
      ok: false,
      reason: "no_record",
    })
  })
})

describe("verifyBinding (webhook and completion paths, R-032)", () => {
  const check = (cartRow: unknown, record: unknown, sessionId?: string) =>
    verifyBinding(
      { graph: async () => ({ data: cartRow ? [cartRow] : [] }) },
      { findByCart: async () => record } as never,
      "cart_01TEST",
      sessionId
    )

  it("ok for the bound session and unchanged cart", async () => {
    const record = {
      binding_hash: bindingHash(cart()),
      bound_session_id: "payses_1",
    }
    expect(await check(cart(), record, "payses_1")).toEqual({ ok: true })
  })

  it("fails closed: cart gone, changed, other or missing session", async () => {
    const record = {
      binding_hash: bindingHash(cart()),
      bound_session_id: "payses_1",
    }
    expect(await check(null, record, "payses_1")).toEqual({
      ok: false,
      reason: "no_record",
    })
    expect(await check({ ...cart(), total: 1 }, record, "payses_1")).toEqual({
      ok: false,
      reason: "changed",
    })
    expect(await check(cart(), record, "payses_2")).toEqual({
      ok: false,
      reason: "other_session",
    })
    expect(await check(cart(), record, undefined)).toEqual({
      ok: false,
      reason: "other_session",
    })
    expect(await check(cart(), null, "payses_1")).toEqual({
      ok: false,
      reason: "no_record",
    })
  })

  it("missing amounts hash as empty, not as zero", () => {
    const a = bindingHash({ ...cart(), tax_total: null })
    expect(a).not.toBe(bindingHash({ ...cart(), tax_total: 0 }))
    expect(a).toBe(bindingHash({ ...cart(), tax_total: undefined }))
  })
})

describe("attention event (section 1.6)", () => {
  it("emits ac.payment.unreconciled with ids only, once", async () => {
    let marked = false
    const orderAccess: any = {
      markAttention: jest.fn(async () => {
        const first = !marked
        marked = true
        return first
      }),
    }
    const emit = jest.fn(async () => undefined)
    const logger = { warn: jest.fn(), error: jest.fn() }
    const args = {
      orderAccess,
      eventBus: { emit },
      logger,
      cartId: "cart_1",
      paymentSessionId: "payses_1",
      reason: "unreconciled" as const,
    }
    expect(await flagAttention(args)).toBe(true)
    expect(await flagAttention(args)).toBe(false)
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledWith({
      name: UNRECONCILED_EVENT,
      data: { cart_id: "cart_1", payment_session_id: "payses_1" },
    })
  })

  it("never throws when marking or emitting fails", async () => {
    const logger = { warn: jest.fn(), error: jest.fn() }
    const base = {
      logger,
      cartId: "cart_1",
      reason: "binding_mismatch" as const,
    }
    await expect(
      flagAttention({
        ...base,
        orderAccess: {
          markAttention: async () => {
            throw new Error("db down")
          },
        } as any,
      })
    ).resolves.toBe(false)
    await expect(
      flagAttention({
        ...base,
        orderAccess: { markAttention: async () => true } as any,
        eventBus: {
          emit: async () => {
            throw new Error("bus down")
          },
        },
      })
    ).resolves.toBe(true)
    expect(logger.error).toHaveBeenCalledTimes(2)
  })
})

describe("session reuse (AG6-04)", () => {
  const now = 1_800_000_000
  const ps = {
    id: "payses_1",
    provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
    status: "pending",
    data: {
      checkout_url: "https://checkout.stripe.com/c/pay/cs_test_1",
      checkout_session_id: "cs_test_1",
      order_ref: "R".repeat(22),
      amount_cents: 2590,
    },
  }
  const cs = (over: Record<string, unknown> = {}) =>
    ({
      id: "cs_test_1",
      status: "open",
      livemode: false,
      mode: "payment",
      currency: "eur",
      amount_total: 2590,
      client_reference_id: "R".repeat(22),
      expires_at: now + REUSE_MARGIN_SECONDS + 60,
      metadata: {
        session_id: "payses_1",
        amount_cents: "2590",
        order_ref: "R".repeat(22),
      },
      ...over,
    }) as any
  const exp = { totalCents: 2590, orderRef: "R".repeat(22), nowSeconds: now }

  it("reuses only an open, matching session", () => {
    expect(reuseRefusal(ps, cs(), exp)).toBeNull()
  })

  it.each([
    ["not_retrieved", undefined],
    ["not_retrieved", cs({ id: "cs_test_other" })],
    ["not_open", cs({ status: "expired" })],
    ["not_open", cs({ status: "complete", payment_status: "unpaid" })],
    ["unexpected_session", cs({ livemode: true })],
    ["unexpected_session", cs({ mode: "subscription" })],
    ["unexpected_session", cs({ currency: "usd" })],
    [
      "metadata_mismatch",
      cs({
        metadata: {
          session_id: "payses_2",
          amount_cents: "2590",
          order_ref: "R".repeat(22),
        },
      }),
    ],
    ["metadata_mismatch", cs({ client_reference_id: "X".repeat(22) })],
    ["amount_mismatch", cs({ amount_total: 2591 })],
    [
      "amount_mismatch",
      cs({
        metadata: {
          session_id: "payses_1",
          amount_cents: "1",
          order_ref: "R".repeat(22),
        },
      }),
    ],
    ["expires_soon", cs({ expires_at: now + REUSE_MARGIN_SECONDS })],
  ])("refuses with %s", (reason, session) => {
    expect(reuseRefusal(ps, session, exp)).toBe(reason)
  })

  it("candidate: pending Stripe session with this ref and amount", () => {
    const c = { payment_collection: { payment_sessions: [ps] } }
    expect(reuseCandidate(c, 2590, "R".repeat(22))).toBe(ps)
    expect(reuseCandidate(c, 2591, "R".repeat(22))).toBeUndefined()
    expect(reuseCandidate(c, 2590, "X".repeat(22))).toBeUndefined()
    expect(
      reuseCandidate(
        {
          payment_collection: {
            payment_sessions: [{ ...ps, status: "authorized" }],
          },
        },
        2590,
        "R".repeat(22)
      )
    ).toBeUndefined()
  })
})
