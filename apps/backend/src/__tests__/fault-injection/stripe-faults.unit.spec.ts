import { createStripeClient } from "../../modules/stripe-checkout/client"
import {
  StripeRefundRefused,
  createStripeRefundExecutor,
  type StripeRefundRequest,
} from "../../modules/stripe-checkout/refund"
import type { Authorization } from "../../lib/ops/governance-port"
import { FaultHttpServer, closedPort } from "./fault-server"

/**
 * AG-015-18: the REAL Stripe SDK against a scripted fault server. Failure
 * modes are real socket behaviour: 5xx, 429, malformed JSON, resets,
 * truncated bodies, slow answers, duplicate answers.
 * Fail-safe claims: no refund is ever assumed from an unclear answer, a
 * retry carries the same idempotency key (so Stripe can never refund twice),
 * and nothing customer-facing leaks from the error.
 */
const ALLOW: Authorization = { decision: "allow", policy_version: "t" }
const KEY = "ac-refund:pprfd_9:a1"
const req = (over: Partial<StripeRefundRequest> = {}): StripeRefundRequest => ({
  payment_intent_id: "pi_fault1",
  amount_minor: 2_000,
  currency: "eur",
  idempotency_key: KEY,
  refund_request_id: "pprfd_9",
  attempt: 1,
  ...over,
})
const refund = (over: Record<string, unknown> = {}) => ({
  id: "re_fault1",
  object: "refund",
  amount: 2_000,
  currency: "eur",
  status: "succeeded",
  payment_intent: "pi_fault1",
  metadata: { ac_refund_key: KEY },
  ...over,
})

const server = new FaultHttpServer()
const env = () => ({
  STRIPE_TEST_SECRET_KEY: "sk_test_faultinjection",
  NODE_ENV: "test",
  STRIPE_FIXTURE_API_URL: server.url,
})

beforeAll(() => server.start())
afterAll(() => server.stop())

describe("Stripe refund against a faulty API", () => {
  it("5xx then success: the retry carries the SAME idempotency key, one refund results", async () => {
    server.script([{ kind: "json", status: 500, body: { error: {} } }], {
      kind: "json",
      body: refund(),
    })
    const out = await createStripeRefundExecutor(env()).create(req(), ALLOW)
    expect(out).toMatchObject({ kind: "refund", refund: { id: "re_fault1" } })
    const keys = server.seen.map((s) => s.headers["idempotency-key"])
    expect(keys.length).toBeGreaterThanOrEqual(2)
    expect(new Set(keys)).toEqual(new Set([KEY]))
  }, 30_000)

  it("5xx forever: unknown (never 'rejected', never a refund), key reused on every try", async () => {
    server.script([], { kind: "json", status: 503, body: { error: {} } })
    const out = await createStripeRefundExecutor(env()).create(req(), ALLOW)
    expect(out.kind).toBe("unknown")
    expect(
      new Set(server.seen.map((s) => s.headers["idempotency-key"]))
    ).toEqual(new Set([KEY]))
  }, 30_000)

  it("429 on every try: unknown, settled later by lookup", async () => {
    server.script([], { kind: "json", status: 429, body: { error: {} } })
    expect(
      await createStripeRefundExecutor(env()).create(req(), ALLOW)
    ).toEqual({ kind: "unknown", code: "stripe_rate_limited" })
  }, 30_000)

  it.each([
    [
      "HTML instead of JSON",
      { kind: "raw", body: "<html>bad gateway</html>", type: "text/html" },
    ],
    ["malformed JSON", { kind: "raw", body: '{"id": "re_1", "obj' }],
    ["empty body", { kind: "raw", body: "" }],
    ["JSON null", { kind: "raw", body: "null" }],
    [
      "a refund for another PaymentIntent",
      { kind: "json", body: refund({ payment_intent: "pi_other" }) },
    ],
    [
      "a refund with a wrong id shape",
      { kind: "json", body: refund({ id: "../x" }) },
    ],
    ["a negative amount", { kind: "json", body: refund({ amount: -5 }) }],
    [
      "an unknown status",
      { kind: "json", body: refund({ status: "teleported" }) },
    ],
  ] as const)(
    "200 with %s is unknown, never success",
    async (_n, step) => {
      server.script([], step as never)
      const out = await createStripeRefundExecutor(env()).create(req(), ALLOW)
      expect(out.kind).toBe("unknown")
    },
    30_000
  )

  it("connection reset and truncated body are unknown", async () => {
    server.script([], { kind: "reset" })
    expect(
      (await createStripeRefundExecutor(env()).create(req(), ALLOW)).kind
    ).toBe("unknown")
    server.script([], { kind: "truncate", body: '{"id":"re_fault1","obj' })
    expect(
      (await createStripeRefundExecutor(env()).create(req(), ALLOW)).kind
    ).toBe("unknown")
  }, 40_000)

  it("a slow answer inside the timeout still succeeds once", async () => {
    server.script([], {
      kind: "delay",
      ms: 400,
      then: { kind: "json", body: refund() },
    })
    const out = await createStripeRefundExecutor(env()).create(req(), ALLOW)
    expect(out.kind).toBe("refund")
    expect(server.seen).toHaveLength(1)
  })

  it("a definite Stripe refusal (402 card_error) is rejected after exactly one request", async () => {
    server.script([], {
      kind: "json",
      status: 402,
      body: {
        error: {
          type: "card_error",
          code: "charge_already_refunded",
          message: "x",
        },
      },
    })
    const out = await createStripeRefundExecutor(env()).create(req(), ALLOW)
    expect(out).toEqual({
      kind: "rejected",
      code: "stripe_charge_already_refunded",
    })
    expect(server.seen).toHaveLength(1)
  })

  it("a duplicate (replayed) answer for the same key yields the same refund", async () => {
    server.script([], { kind: "json", body: refund() })
    const ex = createStripeRefundExecutor(env())
    const a = await ex.create(req(), ALLOW)
    const b = await ex.create(req(), ALLOW)
    expect(a).toEqual(b)
    expect(
      new Set(server.seen.map((s) => s.headers["idempotency-key"]))
    ).toEqual(new Set([KEY]))
  })

  it("denied or unauthorised: no request leaves the process", async () => {
    server.script([], { kind: "json", body: refund() })
    await expect(
      createStripeRefundExecutor(env()).create(req(), {
        decision: "deny",
        policy_version: "t",
        reasons: ["x"],
      })
    ).rejects.toBeInstanceOf(StripeRefundRefused)
    expect(server.seen).toHaveLength(0)
  })

  it("Stripe refused to list: lookup is unknown, never 'absent' (no blind re-send)", async () => {
    server.script([], { kind: "json", status: 500, body: { error: {} } })
    const ref = { payment_intent_id: "pi_fault1", idempotency_key: KEY }
    expect(await createStripeRefundExecutor(env()).lookup(ref)).toEqual({
      kind: "unknown",
      code: "stripe_no_answer",
    })
    server.script([], { kind: "raw", body: "not json" })
    expect((await createStripeRefundExecutor(env()).lookup(ref)).kind).toBe(
      "unknown"
    )
    server.script([], { kind: "json", body: { data: "oops" } })
    expect((await createStripeRefundExecutor(env()).lookup(ref)).kind).toBe(
      "unknown"
    )
  }, 40_000)

  it("a closed port (Stripe unreachable) is unknown without hanging", async () => {
    const port = await closedPort()
    const started = Date.now()
    const out = await createStripeRefundExecutor({
      ...env(),
      STRIPE_FIXTURE_API_URL: `http://127.0.0.1:${port}`,
    }).create(req(), ALLOW)
    expect(out.kind).toBe("unknown")
    expect(Date.now() - started).toBeLessThan(20_000)
  }, 30_000)
})

describe("Stripe Checkout Session creation against a faulty API", () => {
  const client = () =>
    createStripeClient({
      apiKey: "sk_test_faultinjection",
      apiEndpoint: { host: "127.0.0.1", port: server.port, protocol: "http" },
    })!
  const params = {
    mode: "payment" as const,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "eur",
          unit_amount: 1295,
          product_data: { name: "x" },
        },
      },
    ],
    success_url: "https://shop.example/ok",
    cancel_url: "https://shop.example/no",
  }

  it("5xx then success: automatic retries reuse one idempotency key (no second session)", async () => {
    server.script([{ kind: "json", status: 502, body: { error: {} } }], {
      kind: "json",
      body: { id: "cs_test_1", object: "checkout.session", url: "https://x" },
    })
    const s = await client().checkout.sessions.create(params, {
      idempotencyKey: "ac-cs:1",
    })
    expect(s.id).toBe("cs_test_1")
    expect(
      new Set(server.seen.map((x) => x.headers["idempotency-key"]))
    ).toEqual(new Set(["ac-cs:1"]))
  }, 30_000)

  it("5xx forever rejects with a typed Stripe error carrying no card or customer data", async () => {
    server.script([], { kind: "json", status: 500, body: { error: {} } })
    const e = await client()
      .checkout.sessions.create(params)
      .catch((x) => x)
    expect(e.type).toMatch(/^Stripe/)
    expect(JSON.stringify(e.message)).not.toMatch(/sk_test|4242/)
  }, 30_000)

  it("malformed answer rejects or yields an object without a usable url (callers validate)", async () => {
    server.script([], { kind: "raw", body: "<<<" })
    await expect(
      client().checkout.sessions.create(params)
    ).rejects.toBeDefined()
  }, 30_000)
})
