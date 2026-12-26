/**
 * Launch-week alert signals (B126-04, docs/operations/launch-week-alerts.md):
 * each log line a probe or the owner relies on is asserted by event name and
 * field names, and never carries PII (synthetic data only).
 */
const verify = jest.fn()
jest.mock("../../../modules/stripe-checkout/signature", () => ({
  verifyStripeEvent: (...a: unknown[]) => verify(...a),
  verifyStripeEventAny: (...a: unknown[]) => verify(...a),
}))

const mapped = jest.fn()
jest.mock("../../../modules/stripe-checkout/webhook", () => ({
  // Real dispute helpers (B157-02); only the payment mapping is stubbed.
  ...jest.requireActual("../../../modules/stripe-checkout/webhook"),
  mapStripeEvent: (...a: unknown[]) => mapped(...a),
  // Dispute events are routed before mapStripeEvent (B157-02); none in this spec.
  isDisputeEventType: () => false,
  mapDisputeEvent: jest.fn(),
  // Refund events are routed before mapStripeEvent too (B183-09); none here.
  isRefundEventType: () => false,
  mapRefundEvent: jest.fn(),
}))

import { stripeWebhookGuard } from "../../../api/guards/stripe-webhook"
import { flagAttention } from "../../checkout/cart-binding"
import commerceCeoCycles from "../../../jobs/commerce-ceo-cycles"
import financeLedgerBackfill from "../../../jobs/finance-ledger-backfill"

jest.mock("../../../workflows/commerce-ceo/schedule", () => ({
  scheduleEnabled: () => true,
  runScheduledCycles: async () => {
    throw new Error("boom jane@example.test")
  },
  runScheduledReports: jest.fn(),
}))
jest.mock("../../../workflows/finance/producers", () => ({
  backfillLedgerRefs: async () => {
    throw Object.assign(new Error("db jane@example.test"), { code: "E_DB" })
  },
}))

const EMAIL = "jane@example.test"
function recorder() {
  const lines: string[] = []
  const push = (m: string) => void lines.push(m)
  return {
    lines,
    logger: { info: push, warn: push, error: push },
  }
}
const has = (lines: string[], needle: string) =>
  lines.some((l) => l.includes(needle))

describe("webhook guard alert lines", () => {
  const res = () => {
    const r: any = { statusCode: 200, on: jest.fn() }
    r.status = (c: number) => ((r.statusCode = c), r)
    r.json = jest.fn(() => r)
    return r
  }
  const req = (logger: unknown, orderAccess: unknown, query?: unknown) =>
    ({
      rawBody: Buffer.from("{}"),
      headers: { "stripe-signature": "x" },
      scope: {
        resolve: (k: string) =>
          k === "logger" ? logger : k === "query" ? query : orderAccess,
      },
    }) as any

  beforeEach(() => verify.mockReset())

  it("logs webhook.rejected with reason only on a bad signature", async () => {
    verify.mockImplementation(() => {
      throw new Error("bad sig")
    })
    const { lines, logger } = recorder()
    const r = res()
    await stripeWebhookGuard(req(logger, {}), r, jest.fn())
    expect(r.statusCode).toBe(400)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain("[stripe-webhook] webhook.rejected")
    expect(lines[0]).toContain("reason=invalid_signature")
  })

  it("logs webhook.dedupe_unavailable (500) when the claim store fails", async () => {
    verify.mockReturnValue({ id: "evt_1", type: "checkout.session.completed" })
    const { lines, logger } = recorder()
    const r = res()
    const oa = {
      claimStripeEvent: async () => {
        throw new Error(EMAIL)
      },
    }
    await stripeWebhookGuard(req(logger, oa), r, jest.fn())
    expect(r.statusCode).toBe(500)
    expect(lines[0]).toContain("webhook.dedupe_unavailable")
    expect(lines[0]).toContain("event_id=evt_1")
    expect(has(lines, EMAIL)).toBe(false)
  })

  it("logs webhook.lookup_failed (500) when the session lookup throws", async () => {
    verify.mockReturnValue({ id: "evt_2", type: "checkout.session.completed" })
    mapped.mockReturnValue({
      action: "captured",
      session_id: "ps_1",
      order_ref: "ref_1",
      amount_cents: 100,
    })
    const { lines, logger } = recorder()
    const r = res()
    const oa = { claimStripeEvent: async () => true }
    const query = {
      graph: async () => {
        throw new Error(EMAIL)
      },
    }
    const next = jest.fn()
    await stripeWebhookGuard(req(logger, oa, query), r, next)
    expect(r.statusCode).toBe(500)
    expect(has(lines, "[stripe-webhook] webhook.lookup_failed")).toBe(true)
    expect(has(lines, "event_id=evt_2")).toBe(true)
    expect(has(lines, EMAIL)).toBe(false)
    expect(next).not.toHaveBeenCalled()
  })
})

describe("flagAttention failure lines", () => {
  const base = { cartId: "cart_1", reason: "binding_mismatch" } as const
  it("logs attention.mark_failed with ids only and returns false", async () => {
    const { lines, logger } = recorder()
    const ok = await flagAttention({
      ...base,
      logger: logger as any,
      orderAccess: {
        markAttention: async () => {
          throw new Error(EMAIL)
        },
      } as any,
    })
    expect(ok).toBe(false)
    expect(lines).toEqual([
      expect.stringContaining("[checkout] attention.mark_failed"),
    ])
    expect(lines[0]).toContain("cart_id=cart_1")
    expect(has(lines, EMAIL)).toBe(false)
  })
  it("logs attention.emit_failed when the event bus throws, state still changed", async () => {
    const { lines, logger } = recorder()
    const ok = await flagAttention({
      ...base,
      logger: logger as any,
      orderAccess: { markAttention: async () => true } as any,
      eventBus: {
        emit: async () => {
          throw new Error(EMAIL)
        },
      } as any,
    })
    expect(ok).toBe(true)
    expect(lines).toEqual([
      expect.stringContaining("[checkout] attention.emit_failed"),
    ])
    expect(has(lines, EMAIL)).toBe(false)
  })
})

describe("job failure lines", () => {
  const container = (logger: unknown) => ({ resolve: () => logger }) as any
  it("logs commerce_ceo cycles.failed with the error name only", async () => {
    const { lines, logger } = recorder()
    await commerceCeoCycles(container(logger))
    expect(lines).toEqual([
      expect.stringContaining("[commerce_ceo] cycles.failed"),
    ])
    expect(lines[0]).toContain("error=Error")
    expect(has(lines, EMAIL)).toBe(false)
  })
  it("logs finance_ledger backfill.failed with the code only", async () => {
    const { lines, logger } = recorder()
    await financeLedgerBackfill(container(logger), {
      FINANCE_LEDGER_BACKFILL: "on",
    })
    expect(lines).toEqual([
      expect.stringContaining("[finance_ledger] backfill.failed"),
    ])
    expect(lines[0]).toContain("code=E_DB")
    expect(has(lines, EMAIL)).toBe(false)
  })
})

describe("rate limiter in-memory warning", () => {
  it("warns once per process when REDIS_URL is missing", async () => {
    const saved = process.env.REDIS_URL
    delete process.env.REDIS_URL
    let mod: typeof import("../../rate-limit")
    jest.isolateModules(() => {
      mod = require("../../rate-limit")
    })
    const { lines, logger } = recorder()
    const l = mod!.createLimiter({
      name: "t",
      limit: 5,
      windowSeconds: 60,
      failMode: "open",
    })
    await l.hit("k1", logger)
    await l.hit("k2", logger)
    process.env.REDIS_URL = saved
    if (saved === undefined) delete process.env.REDIS_URL
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain("[rate-limit] rate_limit.in_memory")
  })
})
