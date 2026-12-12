import { EventEmitter } from "node:events"
import Stripe from "stripe"
import { PaymentActions } from "@medusajs/framework/utils"
import { stripeWebhookGuard } from "../stripe-webhook"
import StripeCheckoutProviderService from "../../../modules/stripe-checkout/service"

/**
 * B112-04: Stripe TEST-mode webhook contract (first-shopping-journey.md
 * section 6). Drives the real ingress guard and the provider's worker
 * re-check with genuinely signed payloads (Stripe SDK test header helper,
 * no network). Collaborators are in-memory fakes: the claim store behaves
 * like the processed_stripe_event unique key.
 */

jest.mock("../../../lib/checkout/cart-binding", () => ({
  verifyBinding: jest.fn(async () => ({ ok: true })),
  flagAttention: jest.fn(async () => undefined),
}))

// Fake values only, built by concatenation (no real-looking secrets).
const SECRET = "whsec_" + "b112" + "contract" + "fixture"
const OTHER_SECRET = "whsec_" + "b112" + "other"
const PAYSES = "payses_01B112CONTRACTFIXTURE00"
const now = () => Math.floor(Date.now() / 1000)

const session = (over: Record<string, unknown> = {}) => ({
  id: "cs_test_b112",
  object: "checkout.session",
  mode: "payment",
  status: "complete",
  payment_status: "paid",
  currency: "eur",
  amount_total: 1295,
  livemode: false,
  client_reference_id: "AbCdEfGhIjKlMnOpQrStUv",
  metadata: {
    session_id: PAYSES,
    amount_cents: "1295",
    order_ref: "AbCdEfGhIjKlMnOpQrStUv",
  },
  ...over,
})

const charge = (over: Record<string, unknown> = {}) => ({
  id: "ch_test_b112",
  object: "charge",
  amount: 1295,
  amount_refunded: 1295,
  refunded: true,
  currency: "eur",
  livemode: false,
  payment_intent: "pi_test_b112",
  ...over,
})

const body = (
  id: string,
  type: string,
  object: unknown,
  extra: Record<string, unknown> = {}
) =>
  JSON.stringify({
    id,
    object: "event",
    type,
    livemode: false,
    created: now(),
    data: { object },
    ...extra,
  })

const sign = (payload: string, secret = SECRET, timestamp = now()) =>
  Stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp })

type Harness = ReturnType<typeof harness>

function harness() {
  const claims = new Set<string>()
  const logs: Array<[string, string]> = []
  const logger = {
    info: (m: string) => logs.push(["info", m]),
    warn: (m: string) => logs.push(["warn", m]),
    error: (m: string) => logs.push(["error", m]),
  }
  const orderAccess = {
    unavailable: false,
    claimStripeEvent: jest.fn(async (id: string) => {
      // yield so that concurrent deliveries really interleave
      await new Promise((r) => setImmediate(r))
      if (orderAccess.unavailable) {
        throw new Error("db down")
      }
      if (claims.has(id)) {
        return false
      }
      claims.add(id)
      return true
    }),
    releaseStripeEvent: jest.fn(async (id: string) => {
      claims.delete(id)
    }),
  }
  const paymentSession = {
    id: PAYSES,
    provider_id: "pp_stripe-checkout_stripe-checkout",
    amount: 12.95,
    currency_code: "eur",
    data: { cart_id: "cart_b112" },
  }
  const query = {
    graph: jest.fn(async () => ({ data: [paymentSession] })),
  }
  const scope = {
    resolve: (key: string) => {
      switch (key) {
        case "logger":
          return logger
        case "query":
          return query
        case "event_bus":
          return { emit: jest.fn() }
        default:
          return orderAccess
      }
    },
  }
  /** What Medusa's route does after next(): 200 by default. */
  let downstreamStatus = 200
  const processed: string[] = []

  async function deliver(payload: string, signature: string | string[]) {
    const res: any = new EventEmitter()
    res.statusCode = 200
    res.status = (code: number) => {
      res.statusCode = code
      return res
    }
    res.json = (b: unknown) => {
      res.body = b
      res.emit("finish")
      return res
    }
    const req: any = {
      rawBody: Buffer.from(payload),
      headers: { "stripe-signature": signature },
      scope,
    }
    const next = jest.fn(() => {
      processed.push(JSON.parse(payload).id)
      res.status(downstreamStatus).json({ received: true })
    })
    await stripeWebhookGuard(req, res, next)
    // let a release triggered by "finish" settle
    await new Promise((r) => setImmediate(r))
    return { status: res.statusCode, body: res.body, next }
  }

  return {
    claims,
    logs,
    orderAccess,
    query,
    paymentSession,
    processed,
    deliver,
    setDownstream: (s: number) => {
      downstreamStatus = s
    },
  }
}

let h: Harness
const ENV = process.env.STRIPE_WEBHOOK_SECRET
beforeEach(() => {
  process.env.STRIPE_WEBHOOK_SECRET = SECRET
  h = harness()
})
afterAll(() => {
  process.env.STRIPE_WEBHOOK_SECRET = ENV
})

const completed = (id = "evt_b112_completed", over = {}) =>
  body(id, "checkout.session.completed", session(over))

describe("contract: signature failures answer 400 and touch nothing", () => {
  const p = completed()
  it.each([
    ["signed with another secret", () => sign(p, OTHER_SECRET)],
    ["header without v1", () => `t=${now()}`],
    ["garbage header", () => "not-a-signature"],
    ["empty header", () => ""],
    ["repeated header", () => [sign(p), sign(p)]],
  ])("%s", async (_n, header) => {
    const r = await h.deliver(p, header() as string)
    expect(r.status).toBe(400)
    expect(r.body).toEqual({
      code: "invalid_signature",
      message: "Invalid signature",
    })
    expect(r.next).not.toHaveBeenCalled()
    expect(h.orderAccess.claimStripeEvent).not.toHaveBeenCalled()
  })

  it("a body changed after signing (amount raised) is rejected", async () => {
    const header = sign(p)
    const tampered = p.replace('"amount_total":1295', '"amount_total":1')
    expect(tampered).not.toBe(p)
    const r = await h.deliver(tampered, header)
    expect(r.status).toBe(400)
    expect(r.next).not.toHaveBeenCalled()
  })

  it("no webhook secret configured: rejected, never accepted unsigned", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET
    const r = await h.deliver(p, sign(p))
    expect(r.status).toBe(400)
    expect(r.next).not.toHaveBeenCalled()
  })

  it("a replayed capture older than 300 s is rejected at ingress", async () => {
    const r = await h.deliver(p, sign(p, SECRET, now() - 301))
    expect(r.status).toBe(400)
    expect(h.claims.size).toBe(0)
  })

  it("within 300 s it is accepted", async () => {
    const r = await h.deliver(p, sign(p, SECRET, now() - 290))
    expect(r.status).toBe(200)
    expect(r.next).toHaveBeenCalledTimes(1)
  })

  it("rejection logs carry no payload data", async () => {
    await h.deliver(p, sign(p, OTHER_SECRET))
    const all = h.logs.map(([, m]) => m).join("\n")
    expect(all).toContain("invalid_signature")
    expect(all).not.toContain(PAYSES)
    expect(all).not.toContain("AbCdEfGhIjKlMnOpQrStUv")
  })

  it("a validly signed event with a malformed ID is refused before any claim", async () => {
    const bad = completed("evt_bad id/../x")
    const r = await h.deliver(bad, sign(bad))
    expect(r.status).toBe(400)
    expect(r.body).toEqual({ code: "invalid_event", message: "Invalid event" })
    expect(h.orderAccess.claimStripeEvent).not.toHaveBeenCalled()
  })
})

describe("contract: duplicate and replayed event IDs are processed once", () => {
  it("the same event delivered twice reaches the payment workflow once", async () => {
    const p = completed()
    const a = await h.deliver(p, sign(p))
    const b = await h.deliver(p, sign(p))
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect(b.body).toEqual({ received: true, duplicate: true })
    expect(h.processed).toEqual(["evt_b112_completed"])
    expect(h.query.graph).toHaveBeenCalledTimes(1)
  })

  it("concurrent deliveries of one event: exactly one is processed", async () => {
    const p = completed()
    const rs = await Promise.all(
      Array.from({ length: 5 }, () => h.deliver(p, sign(p)))
    )
    expect(rs.every((r) => r.status === 200)).toBe(true)
    expect(h.processed).toHaveLength(1)
    expect(rs.filter((r) => (r.body as any)?.duplicate)).toHaveLength(4)
  })

  it("a re-signed copy (fresh timestamp) of a processed event is still a duplicate", async () => {
    const p = completed()
    await h.deliver(p, sign(p, SECRET, now() - 200))
    const again = await h.deliver(p, sign(p, SECRET, now()))
    expect(again.body).toEqual({ received: true, duplicate: true })
    expect(h.processed).toHaveLength(1)
  })

  it("downstream failure releases the claim, so Stripe's retry is processed once", async () => {
    const p = completed()
    h.setDownstream(500)
    const first = await h.deliver(p, sign(p))
    expect(first.status).toBe(500)
    expect(h.orderAccess.releaseStripeEvent).toHaveBeenCalledWith(
      "evt_b112_completed"
    )
    expect(h.claims.has("evt_b112_completed")).toBe(false)
    h.setDownstream(200)
    const retry = await h.deliver(p, sign(p))
    const third = await h.deliver(p, sign(p))
    expect(retry.status).toBe(200)
    expect(third.body).toEqual({ received: true, duplicate: true })
    expect(h.processed).toEqual(["evt_b112_completed", "evt_b112_completed"])
  })

  it("payment-session lookup failure answers 500 and releases the claim", async () => {
    const p = completed()
    h.query.graph.mockRejectedValueOnce(new Error("db"))
    const r = await h.deliver(p, sign(p))
    expect(r.status).toBe(500)
    expect(r.next).not.toHaveBeenCalled()
    expect(h.claims.size).toBe(0)
    const retry = await h.deliver(p, sign(p))
    expect(retry.status).toBe(200)
    expect(h.processed).toHaveLength(1)
  })

  it("dedupe store unavailable: 500 and nothing processed (no at-least-twice)", async () => {
    h.orderAccess.unavailable = true
    const p = completed()
    const r = await h.deliver(p, sign(p))
    expect(r.status).toBe(500)
    expect(r.next).not.toHaveBeenCalled()
  })

  it("a successful delivery keeps its claim (no release on 2xx)", async () => {
    const p = completed()
    await h.deliver(p, sign(p))
    expect(h.orderAccess.releaseStripeEvent).not.toHaveBeenCalled()
    expect(h.claims.has("evt_b112_completed")).toBe(true)
  })
})

describe("contract: unknown event types", () => {
  it.each([
    ["payment_intent.succeeded", { id: "pi_test_1", object: "payment_intent" }],
    ["customer.created", { id: "cus_test_1", object: "customer" }],
    ["charge.dispute.created", { id: "dp_test_1", object: "dispute" }],
    ["a.brand.new.type", session()],
  ])(
    "%s is acknowledged once, never looked up, never a capture",
    async (type, object) => {
      const p = body("evt_b112_unknown", type, object)
      const r = await h.deliver(p, sign(p))
      expect(r.status).toBe(200)
      expect(h.query.graph).not.toHaveBeenCalled()
      const accepted = h.logs.find(([, m]) => m.includes("webhook.accepted"))
      expect(accepted?.[1]).toContain("not_supported")
    }
  )
})

describe("contract: large payloads", () => {
  it("a signed ~1 MB event verifies and maps; padding never changes the outcome", async () => {
    const pad = "x".repeat(1024 * 1024)
    const p = body(
      "evt_b112_large",
      "checkout.session.completed",
      session({ custom_text: { submit: { message: pad } } })
    )
    expect(Buffer.byteLength(p)).toBeGreaterThan(1024 * 1024)
    const r = await h.deliver(p, sign(p))
    expect(r.status).toBe(200)
    expect(h.query.graph).toHaveBeenCalledTimes(1)
    expect(h.processed).toEqual(["evt_b112_large"])
  })

  it("one changed byte in a large signed body is rejected", async () => {
    const pad = "y".repeat(256 * 1024)
    const p = body(
      "evt_b112_large2",
      "checkout.session.completed",
      session({ custom_text: { submit: { message: pad } } })
    )
    const header = sign(p)
    const r = await h.deliver(p.replace("yyyy", "yyyz"), header)
    expect(r.status).toBe(400)
  })

  it("a large non-paid payload never reaches the payment lookup", async () => {
    const p = body("evt_b112_large3", "checkout.session.expired", {
      ...session({ status: "expired", payment_status: "unpaid" }),
      junk: Array.from({ length: 5000 }, (_, i) => ({ i, s: "z".repeat(50) })),
    })
    const r = await h.deliver(p, sign(p))
    expect(r.status).toBe(200)
    expect(h.query.graph).not.toHaveBeenCalled()
  })
})

describe("contract: out-of-order events (ingress guard)", () => {
  it("a refund event before the capture does not block the later capture", async () => {
    const refund = body("evt_b112_refund", "charge.refunded", charge())
    const cap = completed("evt_b112_cap")
    const r1 = await h.deliver(refund, sign(refund))
    expect(r1.status).toBe(200)
    expect(h.query.graph).not.toHaveBeenCalled()
    const r2 = await h.deliver(cap, sign(cap))
    expect(r2.status).toBe(200)
    expect(h.query.graph).toHaveBeenCalledTimes(1)
    expect(h.processed).toEqual(["evt_b112_refund", "evt_b112_cap"])
  })

  it("capture events for one session under two event IDs both pass ingress (dedupe is per event ID; the workflow is idempotent per session)", async () => {
    const a = completed("evt_b112_a")
    const b = body(
      "evt_b112_b",
      "checkout.session.async_payment_succeeded",
      session()
    )
    await h.deliver(a, sign(a))
    await h.deliver(b, sign(b))
    expect(h.processed).toEqual(["evt_b112_a", "evt_b112_b"])
  })

  it("a capture for a session Medusa no longer has (late after cleanup) is acknowledged, never processed", async () => {
    h.query.graph.mockResolvedValueOnce({ data: [] })
    const p = completed()
    const r = await h.deliver(p, sign(p))
    expect(r.status).toBe(200)
    expect(r.next).not.toHaveBeenCalled()
    expect(h.logs.some(([, m]) => m.includes("payment.orphaned"))).toBe(true)
  })

  it("a capture whose amount differs from the Medusa session is acknowledged, never processed", async () => {
    h.paymentSession.amount = 99.99
    const p = completed()
    const r = await h.deliver(p, sign(p))
    expect(r.status).toBe(200)
    expect(r.next).not.toHaveBeenCalled()
    expect(h.logs.some(([, m]) => m.includes("payment.amount_mismatch"))).toBe(
      true
    )
  })
})

describe("contract: out-of-order and unknown events (worker re-check)", () => {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const provider = new StripeCheckoutProviderService({ logger } as never, {
    webhookSecret: SECRET,
  })
  const work = (p: string, ts = now()) =>
    provider.getWebhookActionAndData({
      data: {},
      rawData: Buffer.from(p),
      headers: { "stripe-signature": sign(p, SECRET, ts) },
    })

  it("refund before capture: refund is not_supported, the capture still succeeds", async () => {
    const refund = await work(body("evt_r", "charge.refunded", charge()))
    const cap = await work(completed("evt_c"))
    expect(refund).toEqual({ action: PaymentActions.NOT_SUPPORTED })
    expect(cap).toEqual({
      action: PaymentActions.SUCCESSFUL,
      data: { session_id: PAYSES, amount: "12.95" },
    })
  })

  it("failure or expiry arriving after a capture maps to FAILED/CANCELED, which processPaymentWorkflow ignores (only SUCCESSFUL/AUTHORIZED act)", async () => {
    const failed = await work(
      body(
        "evt_f",
        "checkout.session.async_payment_failed",
        session({ payment_status: "unpaid" })
      )
    )
    const expired = await work(
      body(
        "evt_e",
        "checkout.session.expired",
        session({ status: "expired", payment_status: "unpaid" })
      )
    )
    expect(failed.action).toBe(PaymentActions.FAILED)
    expect(expired.action).toBe(PaymentActions.CANCELED)
    for (const r of [failed, expired]) {
      expect(r.action).not.toBe(PaymentActions.SUCCESSFUL)
      expect(r.action).not.toBe(PaymentActions.AUTHORIZED)
    }
  })

  it("completed but unpaid (async method pending) then async_payment_succeeded: only the latter captures", async () => {
    const pending = await work(completed("evt_p", { payment_status: "unpaid" }))
    const settled = await work(
      body("evt_s", "checkout.session.async_payment_succeeded", session())
    )
    expect(pending).toEqual({ action: PaymentActions.NOT_SUPPORTED })
    expect(settled.action).toBe(PaymentActions.SUCCESSFUL)
  })

  it.each(["payment_intent.succeeded", "charge.succeeded", "a.brand.new.type"])(
    "unknown type %s is NOT_SUPPORTED",
    async (type) => {
      expect(
        await work(body("evt_u", type, { id: "x_1", object: "thing" }))
      ).toEqual({ action: PaymentActions.NOT_SUPPORTED })
    }
  )

  it("idempotent handling: the same signed event maps to the same action every time", async () => {
    const p = completed("evt_same")
    const a = await work(p)
    const b = await work(p)
    const c = await work(p, now() - 1800)
    expect(b).toEqual(a)
    expect(c).toEqual(a)
  })

  it("a large signed event maps like its small twin", async () => {
    const big = completed("evt_big", {
      custom_text: { submit: { message: "q".repeat(512 * 1024) } },
    })
    expect((await work(big)).action).toBe(PaymentActions.SUCCESSFUL)
  })

  it("a worker-side signature failure is NOT_SUPPORTED, never a capture", async () => {
    const p = completed("evt_w")
    const r = await provider.getWebhookActionAndData({
      data: {},
      rawData: Buffer.from(p),
      headers: { "stripe-signature": sign(p, OTHER_SECRET) },
    })
    expect(r).toEqual({ action: PaymentActions.NOT_SUPPORTED })
  })
})
