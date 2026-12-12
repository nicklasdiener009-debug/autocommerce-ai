import { refundLedgerSourceRef } from "../../post-purchase/refunds"
import {
  PROVIDER_REFUND_REF_PREFIX,
  isProviderRefundRef,
  reconcileOrder,
  type LedgerEntry,
  type ProviderRefundFact,
} from ".."

/** recon-v1 and post-purchase Stripe TEST refunds (AG-009-08). */
const T = new Date("2026-12-01T10:00:00.000Z")
let seq = 0
const entry = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: `fent_${++seq}`,
  store_id: "sc_a",
  order_id: "order_1",
  supplier_order_id: null,
  refund_request_id: null,
  kind: "customer_capture_ref",
  amount_minor: 5000,
  currency: "eur",
  status: "confirmed",
  source: "stripe_test",
  source_ref: "pay_1",
  idempotency_key: `key_${seq}`,
  corrects_entry_id: null,
  occurred_at: T,
  recorded_at: T,
  recorded_by: "producer",
  ...over,
})
const capture = () => entry()
const ppRef = (amount: number, re = "re_1", rr = "pprfd_1") =>
  entry({
    kind: "customer_refund_ref",
    amount_minor: -amount,
    source_ref: refundLedgerSourceRef(re),
    refund_request_id: rr,
    recorded_by: "post_purchase",
  })
const fact = (
  amount: number,
  re = "re_1",
  rr = "pprfd_1",
  currency = "eur"
): ProviderRefundFact => ({
  refund_request_id: rr,
  source_ref: refundLedgerSourceRef(re),
  currency,
  amount_minor: amount,
})
const run = (
  entries: LedgerEntry[],
  provider_refunds: ProviderRefundFact[] | null | undefined,
  medusaRefunds: { refund_id: string; amount_minor: number }[] = [],
  captured = 5000
) =>
  reconcileOrder({
    order_id: "order_1",
    entries,
    facts: {
      order_id: "order_1",
      currency: "eur",
      captured_minor: captured,
      refunds: medusaRefunds,
    },
    supplier_orders: null,
    provider_refunds,
  })

describe("recon-v1 post-purchase refunds", () => {
  it("uses the same reference format the refund books", () => {
    expect(
      refundLedgerSourceRef("re_1").startsWith(PROVIDER_REFUND_REF_PREFIX)
    ).toBe(true)
    expect(isProviderRefundRef(ppRef(1))).toBe(true)
    // Medusa refund references (producer, source stripe_test) are not provider refs.
    expect(
      isProviderRefundRef(
        entry({ kind: "customer_refund_ref", source_ref: "ref_01" })
      )
    ).toBe(false)
    // The prefix alone is not enough: the source must be stripe_test.
    expect(
      isProviderRefundRef(
        entry({
          kind: "customer_refund_ref",
          source: "simulation",
          source_ref: "stripe_test:re_1",
        })
      )
    ).toBe(false)
  })

  it("matches a booked post-purchase refund: no discrepancy", () => {
    expect(run([capture(), ppRef(1500)], [fact(1500)])).toEqual([])
  })

  it("fails closed when the refund source was not read (old behaviour, with a reason)", () => {
    for (const source of [null, undefined]) {
      const out = run([capture(), ppRef(1500)], source)
      expect(out).toHaveLength(1)
      expect(out[0]).toMatchObject({
        code: "refund_ref_unmatched",
        ref: "stripe_test:re_1",
        expected_minor: 0,
        actual_minor: 1500,
        details: { reason: "provider_refunds_not_read" },
      })
    }
  })

  it("flags a succeeded refund without a ledger reference as refund_ref_missing", () => {
    const out = run([capture()], [fact(1500)])
    expect(out.map((d) => d.code)).toEqual(["refund_ref_missing"])
    expect(out[0]).toMatchObject({
      ref: "stripe_test:re_1",
      expected_minor: 1500,
      actual_minor: 0,
      details: { refund_request_ids: "pprfd_1" },
    })
  })

  it("flags a different amount, money-exact, as refund_ref_mismatch", () => {
    const out = run([capture(), ppRef(1499)], [fact(1500)])
    expect(out.map((d) => d.code)).toEqual(["refund_ref_mismatch"])
    expect(out[0]).toMatchObject({ expected_minor: 1500, actual_minor: 1499 })
  })

  it("flags a reference booked by another refund request", () => {
    const out = run([capture(), ppRef(1500, "re_1", "pprfd_9")], [fact(1500)])
    expect(out.map((d) => d.code)).toEqual(["refund_ref_mismatch"])
    expect(out[0].details).toMatchObject({ reason: "refund_request_mismatch" })
  })

  it("flags a provider reference no succeeded refund explains", () => {
    const out = run([capture(), ppRef(700, "re_2", "pprfd_2")], [fact(1500)])
    expect(out.map((d) => [d.code, d.ref])).toEqual([
      ["refund_ref_missing", "stripe_test:re_1"],
      ["refund_ref_unmatched", "stripe_test:re_2"],
    ])
    expect(out[1].details).toEqual({ source_ref: "stripe_test:re_2" })
  })

  it("never lets a provider reference stand in for a Medusa refund, or the reverse", () => {
    const out = run(
      [capture(), ppRef(500)],
      [],
      [{ refund_id: "ref_m1", amount_minor: 500 }]
    )
    expect(out.map((d) => [d.code, d.ref])).toEqual([
      ["refund_ref_missing", "ref_m1"],
      ["refund_ref_unmatched", "stripe_test:re_1"],
    ])
    // A wrongly labelled entry is matched against Medusa and reported.
    const wrong = entry({
      kind: "customer_refund_ref",
      amount_minor: -500,
      source: "simulation",
      source_ref: "stripe_test:re_1",
      refund_request_id: "pprfd_1",
    })
    expect(run([capture(), wrong], [fact(500)]).map((d) => d.code)).toEqual([
      "refund_ref_missing",
      "refund_ref_unmatched",
    ])
  })

  it("counts Medusa and post-purchase refunds together against the captured total", () => {
    const out = run(
      [
        capture(),
        ppRef(3000),
        entry({
          kind: "customer_refund_ref",
          amount_minor: -2500,
          source_ref: "ref_m1",
        }),
      ],
      [fact(3000)],
      [{ refund_id: "ref_m1", amount_minor: 2500 }]
    )
    expect(out.map((d) => d.code)).toEqual(["refunds_exceed_captures"])
    expect(out[0]).toMatchObject({
      expected_minor: 5000,
      actual_minor: 5500,
      details: {
        medusa_refunded_minor: 2500,
        provider_refunded_minor: 3000,
        ledger_refunded_minor: 5500,
      },
    })
    // Exactly the captured total is fine.
    expect(
      run(
        [
          capture(),
          ppRef(2500),
          entry({
            kind: "customer_refund_ref",
            amount_minor: -2500,
            source_ref: "ref_m1",
          }),
        ],
        [fact(2500)],
        [{ refund_id: "ref_m1", amount_minor: 2500 }]
      )
    ).toEqual([])
  })

  it("flags an unbooked refund that pushes the total over the captures (truth side)", () => {
    expect(run([capture()], [fact(6000)]).map((d) => d.code)).toEqual([
      "refunds_exceed_captures",
      "refund_ref_missing",
    ])
  })

  it("reports a refund in another currency than the Medusa payment", () => {
    const out = run([capture()], [fact(100, "re_1", "pprfd_1", "usd")])
    expect(out.map((d) => [d.code, d.ref, d.currency])).toEqual([
      ["customer_currency_mismatch", "stripe_test:re_1", "usd"],
    ])
  })

  it("matches several refunds, sums duplicates per reference and ignores corrected-away entries", () => {
    const first = ppRef(1000, "re_1", "pprfd_1")
    const correction = entry({
      kind: "correction",
      amount_minor: 1000,
      corrects_entry_id: first.id,
      source_ref: "corr",
    })
    expect(
      run(
        [capture(), first, correction, ppRef(400, "re_2", "pprfd_2")],
        [fact(400, "re_2", "pprfd_2")]
      )
    ).toEqual([])
  })
})
