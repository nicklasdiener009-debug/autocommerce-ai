import {
  cancelLedgerEntries,
  cancelPlan,
  supplierCancelRefundKey,
} from "../cancel"
import { supplierCostEntry } from "../../finance"

const SO = {
  id: "suord_1",
  order_id: "order_1",
  store_id: "sc_a",
  status: "cancelled",
  connector_kind: "simulation",
  currency: "eur",
  confirmed_cost_minor: 2100,
}
const AT = new Date("2026-12-12T19:00:00Z")

describe("cancelPlan", () => {
  it("cancels locally before purchase", () => {
    for (const s of [
      "draft",
      "awaiting_approval",
      "blocked_by_policy",
    ] as const)
      expect(cancelPlan(s, 0, false)).toEqual({ kind: "local" })
  })
  it("asks the supplier for a live purchase without parcels", () => {
    expect(cancelPlan("accepted", 0, true)).toEqual({ kind: "supplier" })
    expect(cancelPlan("processing", 0, true)).toEqual({ kind: "supplier" })
  })
  it("refuses in-flight, shipped, parcel-bearing and terminal orders", () => {
    expect(cancelPlan("submission_pending", 0, false)).toEqual({
      kind: "refuse",
      code: "supplier_order_in_flight",
    })
    expect(cancelPlan("submission_uncertain", 0, false)).toEqual({
      kind: "refuse",
      code: "supplier_order_in_flight",
    })
    for (const s of [
      "partially_shipped",
      "shipped",
      "delivered",
      "rejected",
      "manual_intervention",
    ] as const)
      expect(cancelPlan(s, 0, true)).toEqual({
        kind: "refuse",
        code: "supplier_order_not_cancellable",
      })
    expect(cancelPlan("processing", 1, true).kind).toBe("refuse")
    expect(cancelPlan("accepted", 0, false).kind).toBe("refuse")
  })
})

describe("cancelLedgerEntries", () => {
  it("without a supplier amount: the cost (same key and fields as the accepted producer) and a PENDING refund at cost (IR-W2-99 M2)", () => {
    const [cost, refund] = cancelLedgerEntries(SO, AT)
    const producer = supplierCostEntry({ ...SO, status: "accepted" }, AT)
    expect("entry" in producer && producer.entry).toEqual(cost)
    expect(cost).toMatchObject({ kind: "supplier_cost", amount_minor: -2100 })
    expect(refund).toMatchObject({
      kind: "supplier_refund",
      amount_minor: 2100,
      status: "pending",
      currency: "eur",
      source: "simulation",
      supplier_order_id: "suord_1",
      idempotency_key: supplierCancelRefundKey("sc_a", "suord_1"),
    })
  })
  it("a stated supplier amount is booked confirmed (a fee leaves a net cost)", () => {
    const [cost, refund] = cancelLedgerEntries(SO, AT, 1800)
    expect(refund).toMatchObject({ amount_minor: 1800, status: "confirmed" })
    expect(cost.amount_minor + refund.amount_minor).toBe(-300)
    expect(cancelLedgerEntries(SO, AT, 2100)[1]).toMatchObject({
      amount_minor: 2100,
      status: "confirmed",
    })
  })
  it("a stated zero books no refund; an amount above the cost is not trusted (pending at cost)", () => {
    expect(cancelLedgerEntries(SO, AT, 0).map((e) => e.kind)).toEqual([
      "supplier_cost",
    ])
    expect(cancelLedgerEntries(SO, AT, 9999)[1]).toMatchObject({
      amount_minor: 2100,
      status: "pending",
    })
  })
  it("books nothing without a positive confirmed cost", () => {
    expect(
      cancelLedgerEntries({ ...SO, confirmed_cost_minor: null }, AT)
    ).toEqual([])
    expect(cancelLedgerEntries({ ...SO, confirmed_cost_minor: 0 }, AT)).toEqual(
      []
    )
  })
  it("a live connector books source supplier", () => {
    const [cost, refund] = cancelLedgerEntries(
      { ...SO, connector_kind: "live" },
      AT
    )
    expect(cost.source).toBe("supplier")
    expect(refund.source).toBe("supplier")
  })
})
