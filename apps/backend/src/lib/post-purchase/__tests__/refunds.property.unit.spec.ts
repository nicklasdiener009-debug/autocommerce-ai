import fc from "fast-check"
import type { Authorization } from "../../ops/governance-port"
import {
  createStripeRefundExecutor,
  type StripeRefundRequest,
} from "../../../modules/stripe-checkout/refund"
import {
  COMMITTED_REFUND_STATUSES,
  PENDING_REFUND_STATUSES,
  checkEarlierAttempt,
  checkRefundAmount,
  classifyLookup,
  classifyProviderOutcome,
  refundCapacity,
  refundGovernanceKey,
  refundLedgerKey,
  refundProviderKey,
  type ProviderLookup,
  type ProviderOutcome,
  type ProviderRefund,
} from ".."
import { PostPurchaseError } from "../errors"

/**
 * B122-05: property tests for refunds and partial refunds (money).
 * Invariants: refunded <= captured over any sequence of partial requests,
 * success only on the exact amount and currency, no early "failed" (so no
 * second refund under a new key), and replay of one attempt is idempotent.
 */

const RUNS = { numRuns: 300 }
const MONEY = 10_000_000 // EUR 100k in cents
const amount = fc.integer({ min: 1, max: MONEY })

type Status = (typeof COMMITTED_REFUND_STATUSES)[number] | "cancelled"
const STATUSES: Status[] = [...COMMITTED_REFUND_STATUSES, "cancelled"]

/** Simulates the service's create path: committed = sum of committed rows. */
function simulate(
  captured: number,
  providerRefunded: number,
  steps: { amount: number; status: Status }[]
) {
  const rows: { amount: number; status: Status }[] = []
  const accepted: number[] = []
  const refused: { amount: number; capacity: number }[] = []
  for (const s of steps) {
    const committed = rows
      .filter((r) =>
        (COMMITTED_REFUND_STATUSES as readonly string[]).includes(r.status)
      )
      .reduce((a, r) => a + r.amount, 0)
    const capacity = refundCapacity({
      captured_minor: captured,
      provider_refunded_minor: providerRefunded,
      committed_minor: committed,
    })
    try {
      checkRefundAmount(s.amount, capacity)
      rows.push({ amount: s.amount, status: s.status })
      accepted.push(s.amount)
    } catch (e) {
      expect(e).toBeInstanceOf(PostPurchaseError)
      expect((e as PostPurchaseError).code).toBe("refund_exceeds_captured")
      refused.push({ amount: s.amount, capacity })
    }
  }
  return { rows, accepted, refused }
}

describe("refund capacity over partial refunds (refunded <= captured)", () => {
  it("money that can still leave never exceeds captured minus provider refunds", () => {
    fc.assert(
      fc.property(
        amount,
        fc.integer({ min: 0, max: MONEY }),
        fc.array(
          fc.record({
            amount,
            status: fc.constantFrom(...STATUSES),
          }),
          { maxLength: 25 }
        ),
        (captured, pr, steps) => {
          const provider = Math.min(pr, captured)
          const { rows, refused } = simulate(captured, provider, steps)
          const committed = rows
            .filter((r) => r.status !== "cancelled")
            .reduce((a, r) => a + r.amount, 0)
          // Succeeded + in flight + failed (may exist at Stripe) never exceed it.
          expect(committed + provider).toBeLessThanOrEqual(captured)
          // A refusal only happens when the amount really is over the remainder.
          for (const r of refused) expect(r.amount).toBeGreaterThan(r.capacity)
        }
      ),
      RUNS
    )
  })

  it("the exact remainder fits once, one cent more never", () => {
    fc.assert(
      fc.property(
        amount,
        fc.array(amount, { maxLength: 10 }),
        (captured, parts) => {
          const { accepted } = simulate(
            captured,
            0,
            parts.map((a) => ({ amount: a, status: "succeeded" as const }))
          )
          const left = captured - accepted.reduce((a, b) => a + b, 0)
          const cap = refundCapacity({
            captured_minor: captured,
            provider_refunded_minor: 0,
            committed_minor: captured - left,
          })
          expect(cap).toBe(left)
          expect(() => checkRefundAmount(left + 1, cap)).toThrow(
            PostPurchaseError
          )
          if (left > 0) {
            expect(() => checkRefundAmount(left, cap)).not.toThrow()
            // After it, nothing is left.
            expect(
              refundCapacity({
                captured_minor: captured,
                provider_refunded_minor: 0,
                committed_minor: captured,
              })
            ).toBe(0)
          }
        }
      ),
      RUNS
    )
  })

  it("capacity is never negative, and never grows when more is committed", () => {
    fc.assert(
      fc.property(
        fc.nat({ max: MONEY }),
        fc.nat({ max: MONEY }),
        fc.nat({ max: MONEY }),
        fc.nat({ max: MONEY }),
        (captured, provider, committed, more) => {
          const a = refundCapacity({
            captured_minor: captured,
            provider_refunded_minor: provider,
            committed_minor: committed,
          })
          const b = refundCapacity({
            captured_minor: captured,
            provider_refunded_minor: provider,
            committed_minor: committed + more,
          })
          expect(a).toBeGreaterThanOrEqual(0)
          expect(b).toBeLessThanOrEqual(a)
          expect(a).toBeLessThanOrEqual(captured)
        }
      ),
      RUNS
    )
  })

  it("refuses every non-integer, non-positive or unsafe amount (rounding)", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.double({ noNaN: false }).filter((n) => !Number.isSafeInteger(n)),
          fc.integer({ max: 0 }),
          fc.constant(Number.MAX_SAFE_INTEGER + 1)
        ),
        (bad) => {
          expect(() => checkRefundAmount(bad, Number.MAX_SAFE_INTEGER)).toThrow(
            PostPurchaseError
          )
        }
      ),
      RUNS
    )
  })

  it("every pending status is committed; a failed refund keeps its amount reserved", () => {
    for (const s of PENDING_REFUND_STATUSES)
      expect(COMMITTED_REFUND_STATUSES).toContain(s)
    expect(COMMITTED_REFUND_STATUSES).toContain("failed")
    expect(COMMITTED_REFUND_STATUSES).toContain("succeeded")
    expect(COMMITTED_REFUND_STATUSES).not.toContain("cancelled")
  })
})

const providerRefund = fc.record<ProviderRefund>({
  id: fc.constantFrom("re_1", "re_2"),
  status: fc.constantFrom(
    "pending",
    "requires_action",
    "succeeded",
    "failed",
    "canceled"
  ),
  amount_minor: fc.integer({ min: 0, max: MONEY }),
  currency: fc.constantFrom("eur", "EUR", "usd"),
})
const outcome: fc.Arbitrary<ProviderOutcome> = fc.oneof(
  providerRefund.map((refund) => ({ kind: "refund" as const, refund })),
  fc.constant({ kind: "rejected" as const, code: "stripe_refused" }),
  fc.constant({ kind: "unknown" as const, code: "stripe_no_answer" })
)
const lookup: fc.Arbitrary<ProviderLookup> = fc.oneof(
  providerRefund.map((refund) => ({ kind: "found" as const, refund })),
  fc.constant({ kind: "absent" as const }),
  fc.constant({ kind: "unknown" as const, code: "stripe_no_answer" })
)

describe("provider answers", () => {
  it("succeeded only from a succeeded refund of exactly the amount and currency", () => {
    fc.assert(
      fc.property(amount, outcome, (expectedAmount, o) => {
        const c = classifyProviderOutcome(
          { amount_minor: expectedAmount, currency: "eur" },
          o
        )
        const exact =
          o.kind === "refund" &&
          o.refund.status === "succeeded" &&
          o.refund.amount_minor === expectedAmount &&
          o.refund.currency === "eur"
        expect(c.next === "succeeded").toBe(exact)
        // A refund object in another amount or currency never fails cleanly
        // (money may have moved): it stays submitted for a person.
        if (
          o.kind === "refund" &&
          (o.refund.amount_minor !== expectedAmount ||
            o.refund.currency !== "eur")
        )
          expect(c).toMatchObject({
            next: "submitted",
            attempt_state: "mismatch",
          })
        // No answer is never a failure (a retry under a new key could double pay).
        if (o.kind === "unknown") expect(c.next).toBe("submitted")
      }),
      RUNS
    )
  })

  it("a refund the provider does not show is never failed inside the settle window", () => {
    fc.assert(
      fc.property(
        amount,
        lookup,
        fc.integer({ min: 0, max: 2 * 86_400_000 }),
        fc.integer({ min: 1, max: 86_400_000 }),
        (expectedAmount, l, elapsed, settle) => {
          const sent = new Date("2026-12-12T10:00:00.000Z")
          const now = new Date(sent.getTime() + elapsed)
          const exp = { amount_minor: expectedAmount, currency: "eur" }
          const c = classifyLookup(exp, l, sent, now, settle)
          if (l.kind === "found") {
            expect(c).toEqual(
              classifyProviderOutcome(exp, { kind: "refund", refund: l.refund })
            )
          } else if (l.kind === "unknown") {
            expect(c).toMatchObject({ next: "submitted" })
          } else if (elapsed < settle) {
            expect(c).toEqual({ too_early: true })
          } else {
            expect(c).toMatchObject({
              next: "failed",
              code: "not_found_at_provider",
            })
          }
          // Replay: the same inputs always classify the same.
          expect(classifyLookup(exp, l, sent, now, settle)).toEqual(c)
        }
      ),
      RUNS
    )
  })

  it("a retry is allowed only when the earlier attempt surely moved no money", () => {
    fc.assert(
      fc.property(lookup, (l) => {
        const clear =
          l.kind === "absent" ||
          (l.kind === "found" &&
            (l.refund.status === "failed" || l.refund.status === "canceled"))
        expect(checkEarlierAttempt(l) === "clear").toBe(clear)
      }),
      RUNS
    )
  })
})

const idPart = fc.stringMatching(/^[A-Za-z0-9_]{1,24}$/)

describe("idempotency keys", () => {
  it("provider keys are distinct per (refund, attempt) and accepted by the executor's format", () => {
    fc.assert(
      fc.property(
        idPart,
        fc.integer({ min: 1, max: 9999 }),
        idPart,
        fc.integer({ min: 1, max: 9999 }),
        (a, n, b, m) => {
          const k1 = refundProviderKey(a, n)
          expect(k1).toMatch(
            /^ac-refund:[A-Za-z0-9_-]{1,128}:a[1-9][0-9]{0,3}$/
          )
          expect(k1 === refundProviderKey(b, m)).toBe(a === b && n === m)
        }
      ),
      RUNS
    )
  })

  it("one ledger key per refund; governance keys are new per call", () => {
    fc.assert(
      fc.property(idPart, idPart, fc.nat(50), fc.nat(50), (r, s, g1, g2) => {
        expect(refundLedgerKey(s, r)).toBe(refundLedgerKey(s, r))
        expect(refundLedgerKey(s, r) === refundLedgerKey(s, `${r}x`)).toBe(
          false
        )
        expect(
          refundGovernanceKey(r, 1, g1) === refundGovernanceKey(r, 1, g2)
        ).toBe(g1 === g2)
      }),
      RUNS
    )
  })
})

describe("Stripe TEST executor replay (no network)", () => {
  const ALLOW: Authorization = { decision: "allow", policy_version: "t" }
  // Fake key built by concatenation (never a real-looking literal).
  const env = { STRIPE_TEST_SECRET_KEY: "sk_" + "test_" + "fixture" }

  /** A fake Stripe that, like Stripe, answers a repeated idempotency key with the first refund. */
  function fakeStripe() {
    const byKey = new Map<string, Record<string, unknown>>()
    let created = 0
    const refunds = {
      create: jest.fn(async (params: any, opts: any) => {
        const hit = byKey.get(opts.idempotencyKey)
        if (hit) return hit
        created += 1
        const r = {
          id: `re_${created}`,
          object: "refund",
          amount: params.amount,
          currency: "eur",
          status: "succeeded",
          payment_intent: params.payment_intent,
          metadata: params.metadata,
        }
        byKey.set(opts.idempotencyKey, r)
        return r
      }),
      list: jest.fn(async () => ({
        data: [...byKey.values()],
        has_more: false,
      })),
    }
    return { refunds, created: () => created }
  }

  it("any number of replays of one attempt create one refund of exactly the amount", async () => {
    await fc.assert(
      fc.asyncProperty(
        amount,
        fc.integer({ min: 1, max: 9999 }),
        fc.integer({ min: 1, max: 5 }),
        async (amt, attempt, replays) => {
          const fake = fakeStripe()
          const ex = createStripeRefundExecutor(env, {
            refunds: fake.refunds as never,
          })
          const req: StripeRefundRequest = {
            payment_intent_id: "pi_1",
            amount_minor: amt,
            currency: "eur",
            idempotency_key: refundProviderKey("pprfd_1", attempt),
            refund_request_id: "pprfd_1",
            attempt,
          }
          const answers: ProviderOutcome[] = []
          for (let i = 0; i < replays; i++)
            answers.push(await ex.create(req, ALLOW))
          expect(fake.created()).toBe(1)
          for (const a of answers) {
            expect(a).toEqual(answers[0])
            expect(
              classifyProviderOutcome({ amount_minor: amt, currency: "eur" }, a)
                .next
            ).toBe("succeeded")
          }
          for (const call of fake.refunds.create.mock.calls) {
            expect(call[0].amount).toBe(amt)
            expect(call[1].idempotencyKey).toBe(req.idempotency_key)
          }
          const found = await ex.lookup({
            payment_intent_id: "pi_1",
            idempotency_key: req.idempotency_key,
          })
          expect(found).toMatchObject({
            kind: "found",
            refund: { amount_minor: amt },
          })
        }
      ),
      { numRuns: 100 }
    )
  })

  it("never sends a non-EUR, non-positive or non-integer amount", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.integer({ max: 0 }),
          fc.double().filter((n) => !Number.isSafeInteger(n)),
          fc.constant(Number.MAX_SAFE_INTEGER + 2)
        ),
        fc.constantFrom("eur", "usd", "EUR"),
        async (amt, currency) => {
          const fake = fakeStripe()
          const ex = createStripeRefundExecutor(env, {
            refunds: fake.refunds as never,
          })
          await expect(
            ex.create(
              {
                payment_intent_id: "pi_1",
                amount_minor: amt,
                currency,
                idempotency_key: "ac-refund:pprfd_1:a1",
                refund_request_id: "pprfd_1",
                attempt: 1,
              },
              ALLOW
            )
          ).rejects.toThrow("invalid_request")
          expect(fake.refunds.create).not.toHaveBeenCalled()
        }
      ),
      { numRuns: 100 }
    )
  })
})
