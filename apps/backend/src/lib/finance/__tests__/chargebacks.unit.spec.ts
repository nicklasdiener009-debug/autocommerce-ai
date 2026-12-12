import {
  chargebackTotals,
  checkEntryInput,
  discrepancyDedupeKey,
  discrepancySeverity,
  reconcileOrder,
  type EntryInput,
  type LedgerEntry,
  type MedusaPaymentFacts,
} from ".."

/** AG-008-06: chargebacks and reversals (commerce-operations.md 4.7.1). */

let seq = 0
const T = new Date("2026-12-01T10:00:00.000Z")
const e = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: `fent_${++seq}`,
  store_id: "sc_a",
  order_id: "order_1",
  supplier_order_id: null,
  refund_request_id: null,
  kind: "chargeback",
  amount_minor: -1000,
  currency: "eur",
  status: "confirmed",
  source: "stripe",
  source_ref: `dp_${seq}`,
  idempotency_key: `key_${seq}`,
  corrects_entry_id: null,
  occurred_at: T,
  recorded_at: T,
  recorded_by: "system",
  ...over,
})
/** A won dispute: money back in. */
const rev = (amount: number, over: Partial<LedgerEntry> = {}) =>
  e({ kind: "chargeback_reversal", amount_minor: amount, ...over })
const cap = (amount: number) =>
  e({ kind: "customer_capture_ref", amount_minor: amount, source: "medusa" })
const ref = (id: string, amount: number) =>
  e({
    kind: "customer_refund_ref",
    amount_minor: -amount,
    source: "medusa",
    source_ref: id,
  })
const facts = (
  captured: number,
  refunds: { refund_id: string; amount_minor: number }[] = []
): MedusaPaymentFacts => ({
  order_id: "order_1",
  currency: "eur",
  captured_minor: captured,
  refunds,
})
const codes = (entries: LedgerEntry[], f: MedusaPaymentFacts | null) =>
  reconcileOrder({
    order_id: "order_1",
    entries,
    facts: f,
    supplier_orders: null,
  })

describe("chargeback entries", () => {
  const input = (over: Partial<EntryInput> = {}): EntryInput => ({
    store_id: "sc_a",
    order_id: "order_1",
    kind: "chargeback",
    amount_minor: -500,
    currency: "eur",
    status: "confirmed",
    source: "stripe",
    source_ref: "dp_1",
    idempotency_key: "k1",
    occurred_at: T.toISOString(),
    recorded_by: "system",
    ...over,
  })
  it("a chargeback is money out and a reversal money in; each sign is checked", () => {
    expect(checkEntryInput(input()).amount_minor).toBe(-500)
    expect(
      checkEntryInput(input({ kind: "chargeback_reversal", amount_minor: 500 }))
        .amount_minor
    ).toBe(500)
    for (const bad of [
      input({ amount_minor: 500 }),
      input({ kind: "chargeback_reversal", amount_minor: -500 }),
    ])
      expect(() => checkEntryInput(bad)).toThrow(/money (out|in)/)
  })
})

describe("chargebackTotals", () => {
  it("sums confirmed nets after corrections; reversals apart", () => {
    const cb = e({ amount_minor: -4900 })
    const fix = e({
      kind: "correction",
      amount_minor: 100,
      corrects_entry_id: cb.id,
    })
    const back = rev(1500, { order_id: "order_2" })
    const superseded = e({ amount_minor: -300 })
    const gone = e({
      kind: "correction",
      amount_minor: 300,
      corrects_entry_id: superseded.id,
    })
    const pending = e({ status: "pending", amount_minor: -777 })
    const usd = e({ currency: "usd", amount_minor: -10 })
    const other = e({ kind: "payment_fee", amount_minor: -99 })
    const t = chargebackTotals(
      [cb, fix, back, superseded, gone, pending, usd, other],
      "eur"
    )
    expect(t).toEqual({
      currency: "eur",
      chargebacks_minor: -4800n,
      reversals_minor: 1500n,
      net_minor: -3300n,
      orders: 2,
      unconfirmed_entries: 1,
      other_currency_entries: 1,
    })
  })
  it("is all zero without chargebacks", () => {
    expect(chargebackTotals([cap(100)], "eur")).toMatchObject({
      chargebacks_minor: 0n,
      reversals_minor: 0n,
      net_minor: 0n,
      orders: 0,
    })
  })
})

describe("recon-v1 with chargebacks (4.7.1)", () => {
  it("a chargeback within the captured money is consistent", () => {
    expect(codes([cap(4900), e({ amount_minor: -4900 })], facts(4900))).toEqual(
      []
    )
  })

  it("refunds plus chargebacks above the captures is critical, with exact amounts", () => {
    const out = codes(
      [cap(1000), ref("re_1", 400), e({ amount_minor: -700 })],
      facts(1000, [{ refund_id: "re_1", amount_minor: 400 }])
    )
    expect(out).toEqual([
      {
        order_id: "order_1",
        code: "chargebacks_exceed_captures",
        ref: "chargebacks",
        expected_minor: 1000,
        actual_minor: 1100,
        currency: "eur",
        details: { refunded_minor: 400, chargebacks_net_minor: 700 },
      },
    ])
    expect(discrepancySeverity("chargebacks_exceed_captures")).toBe("critical")
  })

  it("a reversal offsets its chargeback; refunds alone above captures stay refunds_exceed_captures", () => {
    expect(
      codes(
        [cap(1000), ref("re_1", 400), e({ amount_minor: -700 }), rev(700)],
        facts(1000, [{ refund_id: "re_1", amount_minor: 400 }])
      )
    ).toEqual([])
    expect(
      codes(
        [cap(1000), ref("re_1", 1200), e({ amount_minor: -10 })],
        facts(1000, [{ refund_id: "re_1", amount_minor: 1200 }])
      ).map((d) => d.code)
    ).toEqual(["refunds_exceed_captures"])
  })

  it("a reversal above the chargebacks is reported", () => {
    const out = codes(
      [cap(1000), e({ amount_minor: -200 }), rev(500)],
      facts(1000)
    )
    expect(out.map((d) => [d.code, d.expected_minor, d.actual_minor])).toEqual([
      ["chargeback_reversal_unmatched", 200, 500],
    ])
    expect(discrepancySeverity("chargeback_reversal_unmatched")).toBe("high")
    expect(discrepancyDedupeKey("sc_a", out[0])).toBe(
      "recon-v1:sc_a:order_1:chargeback_reversal_unmatched:chargebacks"
    )
  })

  it("a chargeback in another currency is a currency mismatch and not counted", () => {
    const usd = e({ currency: "usd", amount_minor: -5000 })
    expect(
      codes([cap(1000), usd], facts(1000)).map((d) => [d.code, d.ref])
    ).toEqual([["customer_currency_mismatch", usd.id]])
  })

  it("a chargeback on an order without Medusa payments is reported", () => {
    const out = codes([e({ amount_minor: -100 })], null)
    expect(out.map((d) => [d.code, d.details.references])).toEqual([
      ["medusa_facts_missing", 1],
    ])
  })

  it("unconfirmed and superseded chargebacks do not take part", () => {
    const cb = e({ amount_minor: -5000 })
    expect(
      codes(
        [
          cap(1000),
          e({ status: "estimated", amount_minor: -5000 }),
          cb,
          e({
            kind: "correction",
            amount_minor: 5000,
            corrects_entry_id: cb.id,
          }),
        ],
        facts(1000)
      )
    ).toEqual([])
  })
})
