import {
  checkRefundAmount,
  classifyProviderOutcome,
  refundCapacity,
} from "../refunds"

/** AG-015-55 (MP-2C-03): refund amount and currency edge cases. */
describe("refund capacity and amount edges", () => {
  it("a second request for the whole remainder fits exactly once", () => {
    const cap = (committed: number) =>
      refundCapacity({
        captured_minor: 1_295,
        provider_refunded_minor: 0,
        committed_minor: committed,
      })
    expect(() => checkRefundAmount(1_295, cap(0))).not.toThrow()
    expect(() => checkRefundAmount(1_295, cap(1_295))).toThrow(
      /more than the captured/
    )
    expect(() => checkRefundAmount(1, cap(1_295))).toThrow()
  })

  it("one cent over the capacity is refused, the exact capacity is allowed", () => {
    expect(() => checkRefundAmount(1_001, 1_000)).toThrow()
    expect(() => checkRefundAmount(1_000, 1_000)).not.toThrow()
  })

  it("refuses NaN, Infinity, 0, negatives, floats and unsafe amounts", () => {
    for (const bad of [
      NaN,
      Infinity,
      0,
      -5,
      0.5,
      1295.0000001,
      Number.MAX_SAFE_INTEGER + 1,
    ])
      expect(() => checkRefundAmount(bad, Number.MAX_SAFE_INTEGER)).toThrow()
  })

  it("provider refunds and our committed requests both reduce capacity", () => {
    expect(
      refundCapacity({
        captured_minor: 10_000,
        provider_refunded_minor: 4_000,
        committed_minor: 6_000,
      })
    ).toBe(0)
  })
})

describe("provider outcome currency and amount (MP-2C-03)", () => {
  const expected = { amount_minor: 1_000, currency: "eur" }
  const ok = { id: "re_1", status: "succeeded", amount_minor: 1_000 }

  it("another currency, or the same code in capitals, is never success", () => {
    for (const currency of ["usd", "EUR", "gbp", ""])
      expect(
        classifyProviderOutcome(expected, {
          kind: "found",
          refund: { ...ok, currency },
        } as never).next
      ).toBe("submitted")
  })

  it("a smaller, larger or zero amount is a mismatch even when succeeded", () => {
    for (const amount_minor of [999, 1_001, 0, 100_000])
      expect(
        classifyProviderOutcome(expected, {
          kind: "found",
          refund: { ...ok, currency: "eur", amount_minor },
        } as never)
      ).toMatchObject({
        next: "submitted",
        attempt_state: "mismatch",
        code: "provider_amount_mismatch",
      })
  })

  it("a mismatch on a failed refund is still a mismatch, not a clean failure", () => {
    expect(
      classifyProviderOutcome(expected, {
        kind: "found",
        refund: { ...ok, status: "failed", currency: "eur", amount_minor: 5 },
      } as never).attempt_state
    ).toBe("mismatch")
  })
})
