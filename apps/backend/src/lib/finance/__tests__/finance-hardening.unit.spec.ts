/**
 * B114-02: finance ledger hardening. Behaviour tests for the edges the
 * existing specs leave open: ledger invariants under any sequence of
 * corrections and progressions, totals grouping and order, exact
 * major-to-minor conversion per currency exponent, and reconciliation edges
 * (post-purchase refund references, chargebacks, non-2-decimal currencies).
 */
import fc from "fast-check"
import {
  FinanceError,
  bigSum,
  checkCorrection,
  checkProgression,
  currencyExponent,
  factsFromOrder,
  majorToMinor,
  netOfBig,
  orderTotals,
  reconcileOrder,
  type LedgerEntry,
} from ".."

let seq = 0
const T = new Date("2026-12-01T10:00:00.000Z")
const entry = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: `fent_${++seq}`,
  store_id: "sc_a",
  order_id: "order_1",
  supplier_order_id: null,
  refund_request_id: null,
  kind: "supplier_cost",
  amount_minor: -1000,
  currency: "eur",
  status: "confirmed",
  source: "simulation",
  source_ref: `ref_${seq}`,
  idempotency_key: `key_${seq}`,
  corrects_entry_id: null,
  occurred_at: T,
  recorded_at: T,
  recorded_by: "user_1",
  ...over,
})
const code = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return (e as FinanceError).code
  }
  return "ok"
}
/** Stores a checked row the way the service does (new id, recorded now). */
const stored = (c: ReturnType<typeof checkCorrection>): LedgerEntry =>
  entry({ ...c, occurred_at: T })

describe("ledger invariants (property)", () => {
  it("any sequence of corrections keeps the net on the entry's side of zero, and zero is final", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          ["supplier_cost", -1] as const,
          ["customer_capture_ref", 1] as const,
          ["chargeback", -1] as const,
          ["chargeback_reversal", 1] as const,
          ["adjustment", 1] as const,
          ["adjustment", -1] as const
        ),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.array(fc.integer({ min: -2_000_000, max: 2_000_000 }), {
          maxLength: 25,
        }),
        ([kind, sign], size, deltas) => {
          const target = entry({ kind, amount_minor: sign * size })
          const all: LedgerEntry[] = [target]
          let zeroed = false
          for (const delta of deltas) {
            const before = netOfBig(target, all)
            const result = code(() =>
              checkCorrection(target, all, {
                store_id: "sc_a",
                corrects_entry_id: target.id,
                amount_minor: delta,
                currency: "eur",
                source: "admin",
                source_ref: "fix",
                idempotency_key: `k_${all.length}`,
                occurred_at: T.toISOString(),
                recorded_by: "user_1",
              })
            )
            const next = before + BigInt(delta)
            if (zeroed) {
              // A superseded entry is never revived.
              expect(result).toBe(
                delta === 0 ? "invalid_money" : "entry_superseded"
              )
              continue
            }
            if (delta === 0) expect(result).toBe("invalid_money")
            else if (next !== 0n && Math.sign(Number(next)) !== sign)
              expect(result).toBe("correction_flips_sign")
            else expect(result).toBe("ok")
            if (result === "ok") {
              all.push(
                stored(
                  checkCorrection(target, all, {
                    store_id: "sc_a",
                    corrects_entry_id: target.id,
                    amount_minor: delta,
                    currency: "eur",
                    source: "admin",
                    source_ref: "fix",
                    idempotency_key: `k_${all.length}`,
                    occurred_at: T.toISOString(),
                    recorded_by: "user_1",
                  })
                )
              )
              if (next === 0n) zeroed = true
            }
            const net = netOfBig(target, all)
            expect(net === 0n || Math.sign(Number(net)) === sign).toBe(true)
            // Totals count the corrections where the target counts.
            const [t] = orderTotals(all)
            expect(t.confirmed[kind]).toBe(Number(net))
            expect(t.confirmed.net).toBe(Number(net))
            expect(t.unresolved_corrections).toBe(0)
          }
        }
      ),
      { numRuns: 300 }
    )
  })

  it("progression estimated -> pending -> confirmed counts the amount in the latest status only", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 500_000 }), {
          minLength: 3,
          maxLength: 3,
        }),
        ([a, b, c]) => {
          const est = entry({ status: "estimated", amount_minor: -a })
          const all: LedgerEntry[] = [est]
          let current = est
          for (const [status, amount] of [
            ["pending", -b],
            ["confirmed", -c],
          ] as const) {
            const { entry: e, correction } = checkProgression(current, all, {
              store_id: "sc_a",
              entry_id: current.id,
              status,
              amount_minor: amount,
              source: "supplier",
              source_ref: "so_1",
              idempotency_key: `p_${status}`,
              occurred_at: T.toISOString(),
              recorded_by: "user_1",
            })
            const next = stored(e)
            all.push(next, stored(correction))
            current = next
          }
          const [t] = orderTotals(all)
          expect([
            t.estimated.supplier_cost,
            t.pending.supplier_cost,
            t.confirmed.supplier_cost,
          ]).toEqual([0, 0, -c])
          // The ledger sum of every row equals the latest amount.
          expect(bigSum(all.map((x) => x.amount_minor))).toBe(BigInt(-c))
          // Going back, or progressing a superseded entry, is refused.
          expect(
            code(() =>
              checkProgression(est, all, {
                store_id: "sc_a",
                entry_id: est.id,
                status: "confirmed",
                amount_minor: -1,
                source: "supplier",
                source_ref: "so_1",
                idempotency_key: "again",
                occurred_at: T.toISOString(),
                recorded_by: "user_1",
              })
            )
          ).toBe("already_superseded")
        }
      ),
      { numRuns: 100 }
    )
  })
})

describe("order totals grouping", () => {
  it("groups per order and currency, null order first, then by currency, whatever the input order", () => {
    const rows = [
      entry({ order_id: "order_b", currency: "usd" }),
      entry({ order_id: "order_b", currency: "eur" }),
      entry({ order_id: null, currency: "eur" }),
      entry({ order_id: "order_a", currency: "usd" }),
      entry({ order_id: "order_a", currency: "eur" }),
    ]
    const expected = [
      [null, "eur"],
      ["order_a", "eur"],
      ["order_a", "usd"],
      ["order_b", "eur"],
      ["order_b", "usd"],
    ]
    for (const list of [rows, [...rows].reverse()]) {
      expect(orderTotals(list).map((t) => [t.order_id, t.currency])).toEqual(
        expected
      )
    }
  })

  it("a correction of a correction or of an unknown entry is unresolved and never counted", () => {
    const cost = entry({ amount_minor: -1000 })
    const fix = entry({
      kind: "correction",
      corrects_entry_id: cost.id,
      amount_minor: 100,
    })
    const bad1 = entry({
      kind: "correction",
      corrects_entry_id: fix.id,
      amount_minor: 7,
    })
    const bad2 = entry({
      kind: "correction",
      corrects_entry_id: "fent_missing",
      amount_minor: 11,
    })
    const [t] = orderTotals([cost, fix, bad1, bad2])
    expect(t.confirmed.supplier_cost).toBe(-900)
    expect(t.confirmed.net).toBe(-900)
    expect(t.unresolved_corrections).toBe(18)
  })

  it("never mixes statuses: an estimated cost does not change the confirmed net", () => {
    const [t] = orderTotals([
      entry({ status: "estimated", amount_minor: -400 }),
      entry({ status: "pending", amount_minor: -300 }),
      entry({ status: "confirmed", amount_minor: -200 }),
      entry({ kind: "customer_capture_ref", amount_minor: 1000 }),
    ])
    expect([t.estimated.net, t.pending.net, t.confirmed.net]).toEqual([
      -400, -300, 800,
    ])
  })
})

describe("major to minor units (rounding is refused, never applied)", () => {
  const currencies = { 0: "jpy", 2: "eur", 3: "kwd" } as const

  it("round-trips every amount exactly for 0, 2 and 3 decimal currencies", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(0, 2, 3),
        fc.integer({ min: 0, max: 99_999_999_999_999 }),
        fc.integer({ min: 0, max: 3 }),
        (exp, minor, pad) => {
          const cur = currencies[exp as 0 | 2 | 3]
          expect(currencyExponent(cur)).toBe(exp)
          const s = String(minor).padStart(exp + 1, "0")
          const major = exp === 0 ? s : `${s.slice(0, -exp)}.${s.slice(-exp)}`
          // Trailing zeros are allowed and change nothing.
          const padded =
            exp === 0 && pad > 0
              ? `${major}.${"0".repeat(pad)}`
              : major + "0".repeat(exp ? pad : 0)
          fc.pre(padded.split(".")[0].length <= 15)
          expect(majorToMinor(padded, cur)).toBe(minor)
          expect(majorToMinor({ value: padded }, cur)).toBe(minor)
          // One more non-zero decimal than the currency has is refused.
          expect(
            majorToMinor(`${major}${exp === 0 ? "." : ""}1`, cur)
          ).toBeNull()
        }
      ),
      { numRuns: 300 }
    )
  })

  it("refuses negatives, exponents, blanks, non-finite numbers and oversized amounts", () => {
    for (const v of [
      "-1",
      "-0.01",
      "1e3",
      "1E-2",
      "",
      "   ",
      ".5",
      "5.",
      "+5",
      "0x10",
      "1,50",
      NaN,
      Infinity,
      -1,
      1e21,
      1e-7,
      "1234567890123456",
      null,
      undefined,
      {},
      { other: 1 },
      true,
    ])
      expect(majorToMinor(v, "eur")).toBeNull()
    expect(majorToMinor(" 12.50 ", "eur")).toBe(1250)
    expect(majorToMinor("0.00", "eur")).toBe(0)
    // 15 integer digits in a 3-decimal currency leave the safe range: refused.
    expect(majorToMinor("999999999999999", "kwd")).toBeNull()
    expect(majorToMinor("9007199254740.991", "kwd")).toBe(
      Number.MAX_SAFE_INTEGER
    )
    expect(majorToMinor("9007199254740.992", "kwd")).toBeNull()
  })

  it("Medusa facts normalise the currency case and refuse a payment in another currency", () => {
    const order = (payments: object[], currency_code = "EUR") => ({
      id: "order_1",
      currency_code,
      payment_collections: [{ payments }],
    })
    expect(
      factsFromOrder(
        order([
          { captures: [{ amount: "10.00" }], refunds: [] },
          { currency_code: "eur", captures: [{ amount: { value: "2.5" } }] },
        ])
      )
    ).toEqual({
      facts: {
        order_id: "order_1",
        currency: "eur",
        captured_minor: 1250,
        refunds: [],
      },
      reason: null,
    })
    expect(
      factsFromOrder(
        order([
          { captures: [{ amount: "10.00" }] },
          { currency_code: "usd", captures: [{ amount: "1" }] },
        ])
      ).reason
    ).toBe("mixed_currency")
    expect(
      factsFromOrder(order([{ captures: [{ amount: "10.001" }] }])).reason
    ).toBe("unconvertible_amount")
    expect(
      factsFromOrder(order([{ captures: [{ amount: "1" }] }], "eu")).reason
    ).toBe("mixed_currency")
  })
})

describe("reconciliation edges", () => {
  const facts = (over: object = {}) => ({
    order_id: "order_1",
    currency: "eur",
    captured_minor: 10_000,
    refunds: [] as { refund_id: string; amount_minor: number }[],
    ...over,
  })
  const capture = (amount = 10_000, currency = "eur") =>
    entry({ kind: "customer_capture_ref", amount_minor: amount, currency })
  const recon = (
    entries: LedgerEntry[],
    over: object = {},
    provider_refunds: any = []
  ) =>
    reconcileOrder({
      order_id: "order_1",
      entries,
      facts: facts(over),
      supplier_orders: null,
      provider_refunds,
    })

  it("matches non-2-decimal currencies in minor units (jpy, kwd)", () => {
    for (const [cur, amount] of [
      ["jpy", 1500],
      ["kwd", 12_345],
    ] as const) {
      expect(
        recon(
          [
            capture(amount, cur),
            entry({
              kind: "customer_refund_ref",
              amount_minor: -1,
              currency: cur,
              source_ref: "re_1",
            }),
          ],
          {
            currency: cur,
            captured_minor: amount,
            refunds: [{ refund_id: "re_1", amount_minor: 1 }],
          }
        )
      ).toEqual([])
    }
  })

  it("reports provider refund groups in source_ref order and flags a reference booked without its refund request", () => {
    const ref = (source_ref: string, amount: number, rr: string | null) =>
      entry({
        kind: "customer_refund_ref",
        amount_minor: -amount,
        source: "stripe_test",
        source_ref,
        refund_request_id: rr,
      })
    const out = recon(
      [
        capture(),
        ref("stripe_test:re_b", 300, null),
        ref("stripe_test:re_a", 200, "rr_a"),
      ],
      {},
      [
        {
          refund_request_id: "rr_b",
          source_ref: "stripe_test:re_b",
          currency: "eur",
          amount_minor: 300,
        },
        {
          refund_request_id: "rr_a",
          source_ref: "stripe_test:re_a",
          currency: "eur",
          amount_minor: 250,
        },
      ]
    )
    expect(out.map((d) => [d.code, d.ref, d.details.reason ?? null])).toEqual([
      ["refund_ref_mismatch", "stripe_test:re_a", null],
      ["refund_ref_mismatch", "stripe_test:re_b", "refund_request_mismatch"],
    ])
    // Same amount, right refund request: nothing to report.
    expect(
      recon([capture(), ref("stripe_test:re_a", 250, "rr_a")], {}, [
        {
          refund_request_id: "rr_a",
          source_ref: "stripe_test:re_a",
          currency: "eur",
          amount_minor: 250,
        },
      ])
    ).toEqual([])
  })

  it("chargebacks: a reversal above the chargebacks, a chargeback in another currency, and no double finding when refunds already exceed", () => {
    const cb = (amount: number, currency = "eur") =>
      entry({ kind: "chargeback", amount_minor: -amount, currency })
    const rev = (amount: number) =>
      entry({ kind: "chargeback_reversal", amount_minor: amount })
    expect(recon([capture(), cb(1000), rev(1000)])).toEqual([])
    expect(recon([capture(), cb(1000), rev(1001)]).map((d) => d.code)).toEqual([
      "chargeback_reversal_unmatched",
    ])
    const other = recon([capture(), cb(1000, "usd")])
    expect(other.map((d) => [d.code, d.currency])).toEqual([
      ["customer_currency_mismatch", "usd"],
    ])
    // Refunds 9000 + chargeback 2000 > 10000 captured.
    const refund = entry({
      kind: "customer_refund_ref",
      amount_minor: -9000,
      source_ref: "re_1",
    })
    const r = [{ refund_id: "re_1", amount_minor: 9000 }]
    expect(
      recon([capture(), refund, cb(2000)], { refunds: r }).map((d) => [
        d.code,
        d.actual_minor,
      ])
    ).toEqual([["chargebacks_exceed_captures", 11_000]])
    // Refunds alone already exceed: one finding, not two.
    expect(
      recon([capture(), refund, cb(2000)], {
        captured_minor: 8000,
        refunds: r,
      }).map((d) => d.code)
    ).toEqual(["capture_ref_mismatch", "refunds_exceed_captures"])
  })
})
