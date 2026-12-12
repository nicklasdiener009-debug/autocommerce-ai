import Stripe from "stripe"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { stripeWebhookGuard } from "../guards/stripe-webhook"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../lib/checkout/constants"
import * as binding from "../../lib/checkout/cart-binding"

jest.mock("../../lib/checkout/cart-binding", () => ({
  verifyBinding: jest.fn(),
  flagAttention: jest.fn(async () => true),
}))

// fake test secret, built by concatenation
const SECRET = "whsec" + "_unit_test_only"
const verifyBinding = binding.verifyBinding as jest.Mock
const flagAttention = binding.flagAttention as jest.Mock

function event(over: Record<string, unknown> = {}, session: any = {}) {
  return {
    id: "evt_1",
    object: "event",
    type: "checkout.session.completed",
    livemode: false,
    data: {
      object: {
        object: "checkout.session",
        id: "cs_1",
        mode: "payment",
        livemode: false,
        currency: "eur",
        payment_status: "paid",
        amount_total: 1999,
        metadata: { session_id: "payses_1", amount_cents: "1999" },
        ...session,
      },
    },
    ...over,
  }
}

function setup(opts: {
  ev?: any
  badSig?: boolean
  claim?: boolean | Error
  session?: any
  queryFails?: boolean
}) {
  const payload = JSON.stringify(opts.ev ?? event())
  const header = opts.badSig
    ? "t=1,v1=deadbeef"
    : Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET })
  const logs: string[] = []
  const logger = {
    info: (m: string) => logs.push(m),
    warn: (m: string) => logs.push(m),
    error: (m: string) => logs.push(m),
  }
  const orderAccess = {
    claimStripeEvent: jest.fn(async () => {
      if (opts.claim instanceof Error) throw opts.claim
      return opts.claim ?? true
    }),
    releaseStripeEvent: jest.fn(async () => undefined),
  }
  const query = {
    graph: jest.fn(async () => {
      if (opts.queryFails) throw new Error("db down")
      return { data: opts.session === null ? [] : [opts.session] }
    }),
  }
  const finish: Array<() => void> = []
  const res: any = { statusCode: 0, body: null }
  res.status = (s: number) => ((res.statusCode = s), res)
  res.json = (b: unknown) => ((res.body = b), res)
  res.on = (_e: string, cb: () => void) => finish.push(cb)
  const next = jest.fn()
  const req: any = {
    rawBody: Buffer.from(payload),
    headers: { "stripe-signature": header },
    scope: {
      resolve: (k: string) => {
        if (k === ContainerRegistrationKeys.LOGGER) return logger
        if (k === ContainerRegistrationKeys.QUERY) return query
        if (k === "order_access") return orderAccess
        return { emit: jest.fn() }
      },
    },
  }
  return { req, res, next, logs, orderAccess, query, finish }
}

const goodSession = {
  id: "payses_1",
  provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
  currency_code: "eur",
  amount: 19.99,
  data: { cart_id: "cart_1" },
}

describe("stripeWebhookGuard (money path)", () => {
  const prev = process.env.STRIPE_WEBHOOK_SECRET
  beforeAll(() => {
    process.env.STRIPE_WEBHOOK_SECRET = SECRET
  })
  afterAll(() => {
    process.env.STRIPE_WEBHOOK_SECRET = prev
  })
  beforeEach(() => {
    verifyBinding.mockReset().mockResolvedValue({ ok: true })
    flagAttention.mockClear()
  })

  const run = async (s: ReturnType<typeof setup>) => {
    await stripeWebhookGuard(s.req, s.res, s.next)
    return s
  }

  it("rejects a bad signature with 400 and claims nothing", async () => {
    const s = await run(setup({ badSig: true }))
    expect(s.res.statusCode).toBe(400)
    expect(s.res.body.code).toBe("invalid_signature")
    expect(s.orderAccess.claimStripeEvent).not.toHaveBeenCalled()
    expect(s.next).not.toHaveBeenCalled()
  })

  it("rejects a missing secret as invalid signature", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET
    try {
      const s = await run(setup({}))
      expect(s.res.statusCode).toBe(400)
    } finally {
      process.env.STRIPE_WEBHOOK_SECRET = SECRET
    }
  })

  it("rejects a malformed event id", async () => {
    const s = await run(setup({ ev: event({ id: "evt_bad id!" }) }))
    expect(s.res.statusCode).toBe(400)
    expect(s.res.body.code).toBe("invalid_event")
    expect(s.orderAccess.claimStripeEvent).not.toHaveBeenCalled()
  })

  it("answers 500 when the dedupe store is unavailable", async () => {
    const s = await run(setup({ claim: new Error("down") }))
    expect(s.res.statusCode).toBe(500)
    expect(s.next).not.toHaveBeenCalled()
  })

  it("acknowledges a duplicate delivery without processing", async () => {
    const s = await run(setup({ claim: false }))
    expect(s.res.statusCode).toBe(200)
    expect(s.res.body).toEqual({ received: true, duplicate: true })
    expect(s.next).not.toHaveBeenCalled()
    expect(s.query.graph).not.toHaveBeenCalled()
  })

  it("passes a valid paid event through to next()", async () => {
    const s = await run(setup({ session: goodSession }))
    expect(s.next).toHaveBeenCalledTimes(1)
    expect(s.res.statusCode).toBe(0)
  })

  it("passes non-capture events through without a session lookup", async () => {
    const s = await run(
      setup({ ev: event({ type: "checkout.session.expired" }) })
    )
    expect(s.next).toHaveBeenCalledTimes(1)
    expect(s.query.graph).not.toHaveBeenCalled()
  })

  it("logs payment.orphaned and stops when Medusa has no session", async () => {
    const s = await run(setup({ session: null }))
    expect(s.res.statusCode).toBe(200)
    expect(s.next).not.toHaveBeenCalled()
    expect(s.logs.join("\n")).toContain("payment.orphaned")
  })

  it("treats a session of another provider as orphaned", async () => {
    const s = await run(
      setup({ session: { ...goodSession, provider_id: "pp_other" } })
    )
    expect(s.next).not.toHaveBeenCalled()
    expect(s.logs.join("\n")).toContain("payment.orphaned")
  })

  it.each([
    ["amount differs", { amount: 19.98 }],
    ["currency not eur", { currency_code: "usd" }],
  ])("stops on amount_mismatch when %s", async (_n, patch) => {
    const s = await run(setup({ session: { ...goodSession, ...patch } }))
    expect(s.res.statusCode).toBe(200)
    expect(s.next).not.toHaveBeenCalled()
    expect(s.logs.join("\n")).toContain("payment.amount_mismatch")
  })

  it("flags attention and creates no order on a binding mismatch", async () => {
    verifyBinding.mockResolvedValue({ ok: false, reason: "changed" })
    const s = await run(setup({ session: goodSession }))
    expect(s.res.statusCode).toBe(200)
    expect(s.next).not.toHaveBeenCalled()
    expect(flagAttention).toHaveBeenCalledWith(
      expect.objectContaining({
        cartId: "cart_1",
        reason: "binding_mismatch",
      })
    )
    expect(s.logs.join("\n")).toContain("payment.binding_mismatch")
  })

  it("fails closed without a cart id on the session (no flag)", async () => {
    const s = await run(setup({ session: { ...goodSession, data: {} } }))
    expect(verifyBinding).not.toHaveBeenCalled()
    expect(flagAttention).not.toHaveBeenCalled()
    expect(s.next).not.toHaveBeenCalled()
    expect(s.res.statusCode).toBe(200)
  })

  it("answers 500 when the lookup throws", async () => {
    const s = await run(setup({ queryFails: true }))
    expect(s.res.statusCode).toBe(500)
    expect(s.next).not.toHaveBeenCalled()
    expect(s.logs.join("\n")).toContain("webhook.lookup_failed")
  })

  it("releases the claim when the response ends >= 300, keeps it on 2xx", async () => {
    const bad = await run(setup({ queryFails: true }))
    bad.finish.forEach((f) => f())
    expect(bad.orderAccess.releaseStripeEvent).toHaveBeenCalledWith("evt_1")
    const ok = await run(setup({ session: null }))
    ok.finish.forEach((f) => f())
    expect(ok.orderAccess.releaseStripeEvent).not.toHaveBeenCalled()
  })
})
