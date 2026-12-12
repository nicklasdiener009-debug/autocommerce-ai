jest.mock("../../workflows/finance/producers", () => ({
  recordOrderPaymentRefs: jest.fn(async () => ({})),
  recordPaymentRefs: jest.fn(async () => ({})),
  recordSupplierCost: jest.fn(async () => ({})),
}))
import {
  recordOrderPaymentRefs,
  recordPaymentRefs,
  recordSupplierCost,
} from "../../workflows/finance/producers"
import paymentRefs, {
  config as paymentConfig,
  PAYMENT_REF_EVENTS,
} from "../finance-ledger-payment-refs"
import supplierCost, {
  config as costConfig,
  SUPPLIER_ORDER_ACCEPTED_EVENT,
} from "../finance-ledger-supplier-cost"

const container = { resolve: jest.fn() }
const run = (fn: any, name: string, data: unknown) =>
  fn({ event: { name, data }, container } as never)

beforeEach(() => jest.clearAllMocks())

describe("finance ledger payment refs subscriber", () => {
  it("listens to order.placed, payment.captured and payment.refunded", () => {
    expect(paymentConfig.event).toEqual([...PAYMENT_REF_EVENTS])
    expect(paymentConfig.context?.subscriberId).toBe(
      "ac-finance-ledger-payment-refs"
    )
  })
  it("order.placed records by order id; payment events by payment id", async () => {
    await run(paymentRefs, "order.placed", { id: "order_1" })
    expect(recordOrderPaymentRefs).toHaveBeenCalledWith(
      container,
      "order_1",
      "order.placed"
    )
    await run(paymentRefs, "payment.refunded", { id: "pay_1" })
    expect(recordPaymentRefs).toHaveBeenCalledWith(
      container,
      "pay_1",
      "payment.refunded"
    )
  })
  it("ignores events without an id", async () => {
    for (const data of [undefined, {}, { id: "" }, { id: 7 }])
      await run(paymentRefs, "payment.captured", data)
    expect(recordPaymentRefs).not.toHaveBeenCalled()
    expect(recordOrderPaymentRefs).not.toHaveBeenCalled()
  })
})

describe("finance ledger supplier cost subscriber", () => {
  const event = {
    store_id: "sc_a",
    occurred_at: "2026-12-11T10:00:00.000Z",
    entity: { order_id: "order_1", supplier_order_id: "supord_1" },
  }
  it("listens to ac.supplier_order.accepted", () => {
    expect(costConfig.event).toBe(SUPPLIER_ORDER_ACCEPTED_EVENT)
    expect(SUPPLIER_ORDER_ACCEPTED_EVENT).toBe("ac.supplier_order.accepted")
  })
  it("records the cost of the named supplier order in the event's store", async () => {
    await run(supplierCost, SUPPLIER_ORDER_ACCEPTED_EVENT, event)
    expect(recordSupplierCost).toHaveBeenCalledWith(
      container,
      {
        supplier_order_id: "supord_1",
        store_id: "sc_a",
        occurred_at: "2026-12-11T10:00:00.000Z",
      },
      SUPPLIER_ORDER_ACCEPTED_EVENT
    )
  })
  it("ignores events without a supplier order or store", async () => {
    for (const data of [
      undefined,
      { ...event, entity: {} },
      { ...event, store_id: null },
      { ...event, store_id: "" },
    ])
      await run(supplierCost, SUPPLIER_ORDER_ACCEPTED_EVENT, data)
    expect(recordSupplierCost).not.toHaveBeenCalled()
  })
})
