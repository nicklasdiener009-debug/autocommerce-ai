import fc from "fast-check"
import {
  PostPurchaseError,
  checkEarlierAttempt,
  checkRefundAmount,
  classifyLookup,
  classifyProviderOutcome,
  refundCapacity,
  refundGovernanceKey,
  refundGovernanceParams,
  refundLedgerKey,
  refundLedgerSourceRef,
  refundProviderKey,
  REFUND_LEDGER_SOURCE,
  settleMsFromEnv,
  DEFAULT_RECONCILE_SETTLE_MS,
  MIN_RECONCILE_SETTLE_MS,
  type ProviderRefund,
} from ".."

const expected = { amount_minor: 1_000, currency: "eur" }
const refund = (over: Partial<ProviderRefund> = {}): ProviderRefund => ({
  id: "re_1",
  status: "succeeded",
  amount_minor: 1_000,
  currency: "eur",
  ...over,
})
const err = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return e as PostPurchaseError
  }
  throw new Error("did not throw")
}

describe("refund capacity", () => {
  it("captured minus provider refunds minus committed requests, never below 0", () => {
    expect(
      refundCapacity({
        captured_minor: 5_000,
        provider_refunded_minor: 1_000,
        committed_minor: 1_500,
      })
    ).toBe(2_500)
    expect(
      refundCapacity({
        captured_minor: 1_000,
        provider_refunded_minor: 800,
        committed_minor: 800,
      })
    ).toBe(0)
  })

  it("refuses unsafe or negative inputs", () => {
    for (const bad of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        err(() =>
          refundCapacity({
            captured_minor: bad,
            provider_refunded_minor: 0,
            committed_minor: 0,
          })
        ).code
      ).toBe("invalid_money")
    }
  })

  it("checkRefundAmount: positive integer within capacity", () => {
    expect(() => checkRefundAmount(500, 500)).not.toThrow()
    const e = err(() => checkRefundAmount(501, 500))
    expect(e.code).toBe("refund_exceeds_captured")
    expect(e.status).toBe(409)
    expect(e.details).toEqual({ capacity_minor: 500 })
    expect(err(() => checkRefundAmount(0, 500)).code).toBe("invalid_money")
    expect(err(() => checkRefundAmount(2.5, 500)).code).toBe("invalid_money")
  })

  it("property: a sequence of accepted refunds never exceeds captured", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.array(fc.integer({ min: 1, max: 500_000 }), { maxLength: 30 }),
        (captured, refundedRaw, asks) => {
          const refunded = Math.min(refundedRaw, captured)
          let committed = 0
          for (const a of asks) {
            const cap = refundCapacity({
              captured_minor: captured,
              provider_refunded_minor: refunded,
              committed_minor: committed,
            })
            try {
              checkRefundAmount(a, cap)
              committed += a
            } catch {
              // refused
            }
          }
          expect(committed + refunded).toBeLessThanOrEqual(captured)
        }
      )
    )
  })
})

describe("keys and params", () => {
  it("are stable and per attempt", () => {
    expect(refundProviderKey("pprfd_1", 2)).toBe("ac-refund:pprfd_1:a2")
    expect(refundGovernanceKey("pprfd_1", 2, 5)).toBe(
      "refund:pprfd_1:attempt:2:g5"
    )
    expect(refundLedgerKey("sc_a", "pprfd_1")).toBe(
      "sc_a:customer_refund_ref:pprfd_1:v1"
    )
    expect(
      refundGovernanceParams({
        id: "pprfd_1",
        order_id: "order_1",
        payment_id: "pay_1",
        amount_minor: 10,
        currency: "eur",
        reason_code: "damaged",
      })
    ).toEqual({
      refund_request_id: "pprfd_1",
      order_id: "order_1",
      payment_id: "pay_1",
      amount_minor: 10,
      currency: "eur",
      reason_code: "damaged",
    })
  })
})

describe("classifyProviderOutcome", () => {
  it("succeeded only from a succeeded refund object of the exact amount and currency", () => {
    expect(
      classifyProviderOutcome(expected, { kind: "refund", refund: refund() })
    ).toEqual({
      next: "succeeded",
      attempt_state: "succeeded",
      code: "provider_succeeded",
    })
  })
  it("pending and requires_action stay submitted", () => {
    for (const status of ["pending", "requires_action"] as const) {
      expect(
        classifyProviderOutcome(expected, {
          kind: "refund",
          refund: refund({ status }),
        })
      ).toEqual({
        next: "submitted",
        attempt_state: "pending",
        code: `provider_${status}`,
      })
    }
  })
  it("failed and canceled fail", () => {
    for (const status of ["failed", "canceled"] as const) {
      expect(
        classifyProviderOutcome(expected, {
          kind: "refund",
          refund: refund({ status }),
        }).next
      ).toBe("failed")
    }
  })
  it("another amount or currency is a mismatch, never success", () => {
    for (const r of [
      refund({ amount_minor: 999 }),
      refund({ currency: "usd" }),
    ]) {
      expect(
        classifyProviderOutcome(expected, { kind: "refund", refund: r })
      ).toEqual({
        next: "submitted",
        attempt_state: "mismatch",
        code: "provider_amount_mismatch",
      })
    }
  })
  it("rejected fails, unknown stays submitted as uncertain", () => {
    expect(
      classifyProviderOutcome(expected, { kind: "rejected", code: "stripe_x" })
    ).toEqual({
      next: "failed",
      attempt_state: "failed",
      code: "stripe_x",
    })
    expect(
      classifyProviderOutcome(expected, {
        kind: "unknown",
        code: "stripe_no_answer",
      })
    ).toEqual({
      next: "submitted",
      attempt_state: "uncertain",
      code: "stripe_no_answer",
    })
  })
})

describe("classifyLookup", () => {
  const sent = new Date("2026-12-11T10:00:00Z")
  const later = (ms: number) => new Date(sent.getTime() + ms)
  it("found follows the refund object", () => {
    expect(
      classifyLookup(
        expected,
        { kind: "found", refund: refund() },
        sent,
        later(1)
      ).valueOf()
    ).toMatchObject({ next: "succeeded" })
  })
  it("unknown stays uncertain", () => {
    expect(
      classifyLookup(expected, { kind: "unknown", code: "x" }, sent, later(1))
    ).toEqual({
      next: "submitted",
      attempt_state: "uncertain",
      code: "x",
    })
  })
  it("absent is too early inside the settle window, failed after it", () => {
    expect(
      classifyLookup(expected, { kind: "absent" }, sent, later(1000), 5000)
    ).toEqual({
      too_early: true,
    })
    expect(
      classifyLookup(expected, { kind: "absent" }, sent, later(5000), 5000)
    ).toEqual({
      next: "failed",
      attempt_state: "failed",
      code: "not_found_at_provider",
    })
    expect(
      classifyLookup(
        expected,
        { kind: "absent" },
        sent,
        later(DEFAULT_RECONCILE_SETTLE_MS - 1)
      )
    ).toEqual({ too_early: true })
  })
})

describe("settleMsFromEnv", () => {
  it("defaults, bounds, and allows short windows only in tests", () => {
    expect(settleMsFromEnv({})).toBe(DEFAULT_RECONCILE_SETTLE_MS)
    expect(settleMsFromEnv({ REFUND_RECONCILE_SETTLE_MS: "" })).toBe(
      DEFAULT_RECONCILE_SETTLE_MS
    )
    expect(settleMsFromEnv({ REFUND_RECONCILE_SETTLE_MS: "120000" })).toBe(
      DEFAULT_RECONCILE_SETTLE_MS
    )
    expect(
      settleMsFromEnv({
        REFUND_RECONCILE_SETTLE_MS: String(MIN_RECONCILE_SETTLE_MS),
      })
    ).toBe(MIN_RECONCILE_SETTLE_MS)
    expect(settleMsFromEnv({ REFUND_RECONCILE_SETTLE_MS: "0" })).toBe(
      DEFAULT_RECONCILE_SETTLE_MS
    )
    expect(
      settleMsFromEnv({ REFUND_RECONCILE_SETTLE_MS: "0", NODE_ENV: "test" })
    ).toBe(0)
    expect(settleMsFromEnv({ REFUND_RECONCILE_SETTLE_MS: "abc" })).toBe(
      DEFAULT_RECONCILE_SETTLE_MS
    )
    expect(
      settleMsFromEnv({ REFUND_RECONCILE_SETTLE_MS: String(8 * 86_400_000) })
    ).toBe(DEFAULT_RECONCILE_SETTLE_MS)
  })
})

describe("retry guard and TEST ledger label", () => {
  it("clears an earlier attempt only when it moved no money", () => {
    expect(checkEarlierAttempt({ kind: "absent" })).toBe("clear")
    expect(checkEarlierAttempt({ kind: "unknown", code: "x" })).toBe("unknown")
    for (const status of ["failed", "canceled"] as const)
      expect(
        checkEarlierAttempt({ kind: "found", refund: refund({ status }) })
      ).toBe("clear")
    for (const status of ["pending", "requires_action", "succeeded"] as const)
      expect(
        checkEarlierAttempt({ kind: "found", refund: refund({ status }) })
      ).toBe("money_may_have_moved")
  })

  it("labels refund ledger entries with the Stripe TEST ledger source", () => {
    expect(REFUND_LEDGER_SOURCE).toBe("stripe_test")
    expect(refundLedgerSourceRef("re_1")).toBe("stripe_test:re_1")
  })
})
