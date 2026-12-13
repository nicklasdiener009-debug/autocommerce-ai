import fc from "fast-check"
import {
  chargebackTotals,
  checkEntryInput,
  orderTotals,
  reconcileOrder,
  sameEntry,
  type EntryInput,
  type LedgerEntry,
} from ".."

/**
 * B122-05: property tests for refund and chargeback totals in the ledger
 * (commerce-operations.md 4.7, 4.7.1; recon-v1). Every expected value is
 * recomputed here independently with BigInt.
 */

const RUNS = { numRuns: 300 }
const MONEY = 5_000_000
const amt = fc.integer({ min: 1, max: MONEY })
const T = new Date("2026-12-01T10:00:00.000Z")

function factory() {
  let seq = 0
  return (over: Partial<LedgerEntry>): LedgerEntry => {
    seq += 1
    return {
      id: `fent_${seq}`,
      store_id: "sc_a",
      order_id: "order_1",
      supplier_order_id: null,
      refund_request_id: null,
      kind: "chargeback",
      amount_minor: -1,
      currency: "eur",
      status: "confirmed",
      source: "stripe",
      source_ref: `src_${seq}`,
      idempotency_key: `key_${seq}`,
      corrects_entry_id: null,
      occurred_at: T,
      recorded_at: T,
      recorded_by: "system",
      ...over,
    }
  }
}

const scenario = fc.record({
  captured: amt,
  medusaRefunds: fc.array(amt, { maxLength: 4 }),
  providerRefunds: fc.array(amt, { maxLength: 4 }),
  /** A ledger refund reference Medusa does not know (ledger above truth). */
  ledgerExtra: fc.option(amt, { nil: null }),
  chargebacks: fc.array(
    fc.record({
      amount: amt,
      /** Corrected to zero (superseded): must not count. */
      superseded: fc.boolean(),
      /** Partly corrected back by this much (kept below the amount). */
      partial: fc.nat({ max: MONEY }),
      status: fc.constantFrom("confirmed", "confirmed", "pending", "estimated"),
    }),
    { maxLength: 4 }
  ),
  reversals: fc.array(amt, { maxLength: 3 }),
})

type Scenario = typeof scenario extends fc.Arbitrary<infer S> ? S : never

function build(s: Scenario) {
  const e = factory()
  const entries: LedgerEntry[] = []
  entries.push(
    e({
      kind: "customer_capture_ref",
      amount_minor: s.captured,
      source: "medusa",
    })
  )
  const medusa = s.medusaRefunds.map((a, i) => ({
    refund_id: `ref_${i}`,
    amount_minor: a,
  }))
  for (const r of medusa)
    entries.push(
      e({
        kind: "customer_refund_ref",
        amount_minor: -r.amount_minor,
        source: "medusa",
        source_ref: r.refund_id,
      })
    )
  const provider = s.providerRefunds.map((a, i) => ({
    refund_request_id: `pprfd_${i}`,
    source_ref: `stripe_test:re_${i}`,
    currency: "eur",
    amount_minor: a,
  }))
  for (const p of provider)
    entries.push(
      e({
        kind: "customer_refund_ref",
        amount_minor: -p.amount_minor,
        source: "stripe_test",
        source_ref: p.source_ref,
        refund_request_id: p.refund_request_id,
      })
    )
  if (s.ledgerExtra !== null)
    entries.push(
      e({
        kind: "customer_refund_ref",
        amount_minor: -s.ledgerExtra,
        source: "medusa",
        source_ref: "ref_unknown",
      })
    )
  let cbOut = 0n
  for (const c of s.chargebacks) {
    const cb = e({
      kind: "chargeback",
      amount_minor: -c.amount,
      status: c.status,
    })
    entries.push(cb)
    let net = BigInt(-c.amount)
    if (c.superseded) {
      entries.push(
        e({
          kind: "correction",
          amount_minor: c.amount,
          corrects_entry_id: cb.id,
          status: c.status,
        })
      )
      net = 0n
    } else {
      const back = c.partial % c.amount // 0..amount-1: never flips direction
      if (back > 0) {
        entries.push(
          e({
            kind: "correction",
            amount_minor: back,
            corrects_entry_id: cb.id,
            status: c.status,
          })
        )
        net += BigInt(back)
      }
    }
    if (c.status === "confirmed") cbOut += -net
  }
  let cbIn = 0n
  for (const r of s.reversals) {
    entries.push(e({ kind: "chargeback_reversal", amount_minor: r }))
    cbIn += BigInt(r)
  }
  const sum = (xs: number[]) => xs.reduce((a, b) => a + BigInt(b), 0n)
  const truth = sum(s.medusaRefunds) + sum(s.providerRefunds)
  const ledger = truth + BigInt(s.ledgerExtra ?? 0)
  return {
    entries,
    facts: {
      order_id: "order_1",
      currency: "eur",
      captured_minor: s.captured,
      refunds: medusa,
    },
    provider,
    expected: { truth, ledger, cbOut, cbIn },
  }
}

const recon = (b: ReturnType<typeof build>, entries = b.entries) =>
  reconcileOrder({
    order_id: "order_1",
    entries,
    facts: b.facts,
    supplier_orders: null,
    provider_refunds: b.provider,
  })

const pick = (ds: ReturnType<typeof reconcileOrder>, code: string) =>
  ds.filter((d) => d.code === code)

describe("recon-v1: refunds and chargebacks never exceed captured money", () => {
  it("flags exactly the over-refunded, over-charged-back and unmatched-reversal orders, with exact amounts", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const b = build(s)
        const ds = recon(b)
        const C = BigInt(s.captured)
        const { truth, ledger, cbOut, cbIn } = b.expected
        const worst = truth > ledger ? truth : ledger

        const over = pick(ds, "refunds_exceed_captures")
        expect(over.length).toBe(worst > C ? 1 : 0)
        if (worst > C) {
          expect(over[0].expected_minor).toBe(s.captured)
          expect(over[0].actual_minor).toBe(Number(worst))
        }

        const unmatched = pick(ds, "chargeback_reversal_unmatched")
        expect(unmatched.length).toBe(cbIn > cbOut ? 1 : 0)
        if (cbIn > cbOut) {
          expect(unmatched[0].expected_minor).toBe(Number(cbOut))
          expect(unmatched[0].actual_minor).toBe(Number(cbIn))
        }

        const charged = cbOut > cbIn ? cbOut - cbIn : 0n
        const cbOver = pick(ds, "chargebacks_exceed_captures")
        const flag = charged > 0n && worst <= C && worst + charged > C
        expect(cbOver.length).toBe(flag ? 1 : 0)
        if (flag) expect(cbOver[0].actual_minor).toBe(Number(worst + charged))

        // When nothing is flagged, refunded + net charged back <= captured.
        if (over.length === 0 && cbOver.length === 0)
          expect(worst + charged <= C).toBe(true)

        // Captures always match (built from the same facts).
        expect(pick(ds, "capture_ref_mismatch")).toEqual([])
      }),
      RUNS
    )
  })

  it("the result does not depend on the order of the entries", () => {
    fc.assert(
      fc.property(scenario, fc.integer(), (s, seed) => {
        const b = build(s)
        const shuffled = [...b.entries]
        let x = seed >>> 0
        for (let i = shuffled.length - 1; i > 0; i--) {
          x = (x * 1103515245 + 12345) >>> 0
          const j = x % (i + 1)
          ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
        }
        const key = (ds: ReturnType<typeof reconcileOrder>) =>
          ds
            .map(
              (d) => `${d.code}|${d.ref}|${d.expected_minor}|${d.actual_minor}`
            )
            .sort()
        expect(key(recon(b, shuffled))).toEqual(key(recon(b)))
      }),
      RUNS
    )
  })
})

describe("chargebackTotals", () => {
  it("chargebacks <= 0, reversals >= 0, net = sum, exact against an independent sum", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const b = build(s)
        const t = chargebackTotals(b.entries, "eur")
        expect(t.chargebacks_minor <= 0n).toBe(true)
        expect(t.reversals_minor >= 0n).toBe(true)
        expect(t.net_minor).toBe(t.chargebacks_minor + t.reversals_minor)
        expect(t.chargebacks_minor).toBe(-b.expected.cbOut)
        expect(t.reversals_minor).toBe(b.expected.cbIn)
        expect(t.unconfirmed_entries).toBe(
          s.chargebacks.filter((c) => c.status !== "confirmed").length
        )
        // Same totals in any entry order.
        expect(chargebackTotals([...b.entries].reverse(), "eur")).toEqual(t)
        // Other currencies are counted apart, never summed in.
        expect(chargebackTotals(b.entries, "usd").net_minor).toBe(0n)
      }),
      RUNS
    )
  })

  it("stays exact beyond the safe integer range (no float rounding)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 50 }), (n) => {
        const e = factory()
        const big = Number.MAX_SAFE_INTEGER
        const entries = Array.from({ length: n }, () =>
          e({ kind: "chargeback", amount_minor: -big })
        )
        const t = chargebackTotals(entries, "eur")
        expect(t.chargebacks_minor).toBe(-BigInt(big) * BigInt(n))
        const [g] = orderTotals(entries)
        // Out of range: shown as null and flagged, never a rounded number.
        expect(g.confirmed.chargeback).toBeNull()
        expect(g.overflow).toBe(true)
      }),
      { numRuns: 50 }
    )
  })
})

describe("orderTotals for refunds and chargebacks", () => {
  it("confirmed refund and chargeback totals equal the independent net sums", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const b = build(s)
        const [g] = orderTotals(b.entries)
        expect(g.overflow).toBe(false)
        expect(g.unresolved_corrections).toBe(0)
        expect(g.confirmed.customer_capture_ref).toBe(s.captured)
        expect(g.confirmed.customer_refund_ref).toBe(Number(-b.expected.ledger))
        expect(g.confirmed.chargeback).toBe(Number(-b.expected.cbOut))
        expect(g.confirmed.chargeback_reversal).toBe(Number(b.expected.cbIn))
        expect(g.confirmed.net).toBe(
          s.captured -
            Number(b.expected.ledger) -
            Number(b.expected.cbOut) +
            Number(b.expected.cbIn)
        )
      }),
      RUNS
    )
  })
})

describe("ledger write replay (idempotent booking)", () => {
  const input = (a: number, over: Partial<EntryInput> = {}): EntryInput => ({
    store_id: "sc_a",
    order_id: "order_1",
    refund_request_id: "pprfd_1",
    kind: "customer_refund_ref",
    amount_minor: -a,
    currency: "eur",
    status: "confirmed",
    source: "stripe_test",
    source_ref: "stripe_test:re_1",
    idempotency_key: "sc_a:customer_refund_ref:pprfd_1:v1",
    occurred_at: T.toISOString(),
    recorded_by: "post_purchase",
    ...over,
  })
  const stored = (a: number): LedgerEntry => ({
    id: "fent_1",
    recorded_at: T,
    ...checkEntryInput(input(a)),
  })

  it("a replay with the same content matches; any other amount is a conflict", () => {
    fc.assert(
      fc.property(amt, amt, (a, b) => {
        expect(sameEntry(stored(a), checkEntryInput(input(a)))).toBe(true)
        expect(sameEntry(stored(a), checkEntryInput(input(b)))).toBe(a === b)
      }),
      RUNS
    )
  })

  it("a refund or chargeback in the wrong direction is never booked", () => {
    fc.assert(
      fc.property(
        amt,
        fc.constantFrom("customer_refund_ref", "chargeback") as fc.Arbitrary<
          EntryInput["kind"]
        >,
        (a, kind) => {
          expect(() => checkEntryInput(input(-a, { kind }))).toThrow()
          expect(() =>
            checkEntryInput(
              input(a, { kind: "chargeback_reversal", amount_minor: -a })
            )
          ).toThrow()
        }
      ),
      RUNS
    )
  })
})
