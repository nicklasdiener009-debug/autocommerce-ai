import type { Authorization } from "../../ops/governance-port"
import {
  StripeRefundRefused,
  createStripeRefundExecutor,
  type StripeRefundRequest,
} from "../../../modules/stripe-checkout/refund"

/**
 * The governed Stripe TEST refund method, with the Stripe client replaced at
 * the method boundary (no network). Proves: TEST key only, allow only, the
 * per-attempt idempotency key is sent, success only from Stripe's refund
 * object, and unclear answers are `unknown`.
 */
const ALLOW: Authorization = { decision: "allow", policy_version: "t" }
const DENY: Authorization = {
  decision: "deny",
  policy_version: "t",
  reasons: ["x"],
}
const TEST_ENV = { STRIPE_TEST_SECRET_KEY: "sk_test_fixture_only" }

const req = (over: Partial<StripeRefundRequest> = {}): StripeRefundRequest => ({
  payment_intent_id: "pi_123",
  amount_minor: 1_250,
  currency: "eur",
  idempotency_key: "ac-refund:pprfd_1:a1",
  refund_request_id: "pprfd_1",
  attempt: 1,
  ...over,
})

const stripeRefund = (over: Record<string, unknown> = {}) => ({
  id: "re_1",
  object: "refund",
  amount: 1_250,
  currency: "eur",
  status: "succeeded",
  payment_intent: "pi_123",
  metadata: { ac_refund_key: "ac-refund:pprfd_1:a1" },
  ...over,
})

function fake(
  opts: { create?: () => unknown; list?: (p: any) => unknown } = {}
) {
  const calls: { create: any[]; list: any[] } = { create: [], list: [] }
  const refunds = {
    create: jest.fn(async (params: unknown, options: unknown) => {
      calls.create.push({ params, options })
      return (opts.create ?? (() => stripeRefund()))()
    }),
    list: jest.fn(async (params: unknown) => {
      calls.list.push(params)
      return (opts.list ?? (() => ({ data: [], has_more: false })))(params)
    }),
  }
  return { refunds: refunds as any, calls }
}

const stripeError = (type: string, code?: string) =>
  Object.assign(new Error("stripe"), { type, code })

describe("createStripeRefundExecutor.create", () => {
  it("refuses without a key, with a live or restricted key, before any request", async () => {
    for (const env of [
      {},
      { STRIPE_TEST_SECRET_KEY: "sk_live_x" },
      { STRIPE_TEST_SECRET_KEY: "rk_test_x" },
    ]) {
      const f = fake()
      await expect(
        createStripeRefundExecutor(env, f).create(req(), ALLOW)
      ).rejects.toBeInstanceOf(StripeRefundRefused)
      expect(f.calls.create).toHaveLength(0)
    }
  })

  it("refuses anything but an allow decision", async () => {
    const f = fake()
    await expect(
      createStripeRefundExecutor(TEST_ENV, f).create(req(), DENY)
    ).rejects.toMatchObject({ code: "not_authorised" })
    await expect(
      createStripeRefundExecutor(TEST_ENV, f).create(req(), undefined as never)
    ).rejects.toMatchObject({ code: "not_authorised" })
    expect(f.calls.create).toHaveLength(0)
  })

  it("refuses malformed requests (non-EUR, bad key, bad amount, bad PaymentIntent)", async () => {
    const f = fake()
    const ex = createStripeRefundExecutor(TEST_ENV, f)
    for (const bad of [
      req({ currency: "usd" }),
      req({ idempotency_key: "other" }),
      req({ amount_minor: 0 }),
      req({ amount_minor: 1.5 }),
      req({ payment_intent_id: "ch_1" }),
    ]) {
      await expect(ex.create(bad, ALLOW)).rejects.toMatchObject({
        code: "invalid_request",
      })
    }
    expect(f.calls.create).toHaveLength(0)
  })

  it("sends the attempt's idempotency key and metadata, returns Stripe's refund state", async () => {
    const f = fake()
    const out = await createStripeRefundExecutor(TEST_ENV, f).create(
      req(),
      ALLOW
    )
    expect(out).toEqual({
      kind: "refund",
      refund: {
        id: "re_1",
        status: "succeeded",
        amount_minor: 1_250,
        currency: "eur",
      },
    })
    expect(f.calls.create[0]).toEqual({
      params: {
        payment_intent: "pi_123",
        amount: 1_250,
        metadata: {
          ac_refund_request_id: "pprfd_1",
          ac_refund_attempt: "1",
          ac_refund_key: "ac-refund:pprfd_1:a1",
        },
      },
      options: { idempotencyKey: "ac-refund:pprfd_1:a1", timeout: 20_000 },
    })
  })

  it("an answer that is not a valid refund for this PaymentIntent is unknown", async () => {
    for (const bad of [
      stripeRefund({ status: "weird" }),
      stripeRefund({ payment_intent: "pi_other" }),
      stripeRefund({ payment_intent: null }),
      stripeRefund({ object: "charge" }),
      stripeRefund({ amount: -1 }),
      null,
    ]) {
      const out = await createStripeRefundExecutor(
        TEST_ENV,
        fake({ create: () => bad })
      ).create(req(), ALLOW)
      expect(out).toEqual({ kind: "unknown", code: "stripe_invalid_response" })
    }
    const expanded = await createStripeRefundExecutor(
      TEST_ENV,
      fake({ create: () => stripeRefund({ payment_intent: { id: "pi_123" } }) })
    ).create(req(), ALLOW)
    expect(expanded.kind).toBe("refund")
  })

  it("Stripe refusals are rejected (nothing created); everything else is unknown", async () => {
    const run = (e: unknown) =>
      createStripeRefundExecutor(
        TEST_ENV,
        fake({
          create: () => {
            throw e
          },
        })
      ).create(req(), ALLOW)
    expect(
      await run(
        stripeError("StripeInvalidRequestError", "charge_already_refunded")
      )
    ).toEqual({
      kind: "rejected",
      code: "stripe_charge_already_refunded",
    })
    expect(await run(stripeError("StripeRateLimitError"))).toEqual({
      kind: "unknown",
      code: "stripe_rate_limited",
    })
    expect(await run(stripeError("StripeCardError", "Bad Code!"))).toEqual({
      kind: "rejected",
      code: "stripe_refused",
    })
    for (const type of [
      "StripeAPIError",
      "StripeConnectionError",
      "StripeIdempotencyError",
    ]) {
      expect(await run(stripeError(type))).toEqual({
        kind: "unknown",
        code: "stripe_no_answer",
      })
    }
    expect(await run(new Error("socket hang up"))).toEqual({
      kind: "unknown",
      code: "stripe_no_answer",
    })
  })

  it("timeout then 429: the refund may exist, so the answer is unknown and lookup finds it (IR-W2-07 M1)", async () => {
    // Stripe's client retries a timed-out POST with the same idempotency key;
    // here the first try created the refund and the retry got a 429.
    const created: unknown[] = []
    const f = fake({
      create: () => {
        created.push(stripeRefund())
        throw stripeError("StripeRateLimitError", "rate_limit")
      },
      list: () => ({ data: created, has_more: false }),
    })
    const ex = createStripeRefundExecutor(TEST_ENV, f)
    expect(await ex.create(req(), ALLOW)).toEqual({
      kind: "unknown",
      code: "stripe_rate_limited",
    })
    const found = await ex.lookup({
      payment_intent_id: "pi_123",
      idempotency_key: "ac-refund:pprfd_1:a1",
    })
    expect(found).toMatchObject({ kind: "found", refund: { id: "re_1" } })
  })
})

describe("createStripeRefundExecutor.lookup", () => {
  const ref = {
    payment_intent_id: "pi_123",
    idempotency_key: "ac-refund:pprfd_1:a1",
  }

  it("finds the attempt's refund by its key in the metadata", async () => {
    const f = fake({
      list: () => ({
        data: [
          stripeRefund({ id: "re_0", metadata: { ac_refund_key: "other" } }),
          stripeRefund({ status: "pending" }),
        ],
        has_more: false,
      }),
    })
    expect(await createStripeRefundExecutor(TEST_ENV, f).lookup(ref)).toEqual({
      kind: "found",
      refund: {
        id: "re_1",
        status: "pending",
        amount_minor: 1_250,
        currency: "eur",
      },
    })
    expect(f.calls.list[0]).toEqual({ payment_intent: "pi_123", limit: 100 })
  })

  it("pages, and reports absent only after the last page", async () => {
    const f = fake({
      list: (p: any) =>
        p.starting_after
          ? { data: [], has_more: false }
          : {
              data: [stripeRefund({ id: "re_9", metadata: {} })],
              has_more: true,
            },
    })
    expect(await createStripeRefundExecutor(TEST_ENV, f).lookup(ref)).toEqual({
      kind: "absent",
    })
    expect(f.calls.list[1]).toEqual({
      payment_intent: "pi_123",
      limit: 100,
      starting_after: "re_9",
    })
  })

  it("unusable answers and errors are unknown; endless pages stop", async () => {
    const lookup = (list: (p: any) => unknown) =>
      createStripeRefundExecutor(TEST_ENV, fake({ list })).lookup(ref)
    expect(await lookup(() => ({}))).toEqual({
      kind: "unknown",
      code: "stripe_invalid_response",
    })
    expect(
      await lookup(() => ({ data: [stripeRefund({ status: "x" })] }))
    ).toEqual({
      kind: "unknown",
      code: "stripe_invalid_response",
    })
    expect(
      await lookup(() => ({ data: [{ metadata: {} }], has_more: true }))
    ).toEqual({
      kind: "unknown",
      code: "stripe_invalid_response",
    })
    expect(
      await lookup(() => {
        throw new Error("down")
      })
    ).toEqual({ kind: "unknown", code: "stripe_no_answer" })
    let n = 0
    expect(
      await lookup(() => ({
        data: [stripeRefund({ id: `re_${n++}`, metadata: {} })],
        has_more: true,
      }))
    ).toEqual({ kind: "unknown", code: "stripe_too_many_refunds" })
  })

  it("refuses a malformed reference and a non-test key", async () => {
    await expect(
      createStripeRefundExecutor(TEST_ENV, fake()).lookup({
        ...ref,
        payment_intent_id: "x",
      })
    ).rejects.toMatchObject({ code: "invalid_request" })
    await expect(
      createStripeRefundExecutor(
        { STRIPE_TEST_SECRET_KEY: "sk_live_1" },
        fake()
      ).lookup(ref)
    ).rejects.toMatchObject({ code: "stripe_key_not_test" })
  })

  it("IR-W2-133 M1: a set STRIPE_LIVE_SECRET_KEY refuses refunds before any request", async () => {
    const f = fake()
    const env = { ...TEST_ENV, STRIPE_LIVE_SECRET_KEY: "sk_" + "live_fixture" }
    const ex = createStripeRefundExecutor(env, f)
    await expect(ex.create(req(), ALLOW)).rejects.toMatchObject({
      code: "stripe_key_not_test",
    })
    await expect(ex.lookup(ref)).rejects.toMatchObject({
      code: "stripe_key_not_test",
    })
    expect(f.calls).toEqual({ create: [], list: [] })
  })

  it("without injected refunds it uses the TEST client (local closed port, no internet)", async () => {
    const env = {
      ...TEST_ENV,
      NODE_ENV: "test",
      STRIPE_FIXTURE_API_URL: "http://127.0.0.1:1",
    }
    const ex = createStripeRefundExecutor(env)
    expect(await ex.create(req(), ALLOW)).toEqual({
      kind: "unknown",
      code: "stripe_no_answer",
    })
    expect(await ex.lookup(ref)).toEqual({
      kind: "unknown",
      code: "stripe_no_answer",
    })
  }, 30_000)
})
