import {
  isAdminOrderCancelPath,
  paidCancelException,
  refusePaidOrderCancel,
  unrefundedCapture,
} from "../guards/paid-order-cancel"
import { RecordingExceptionPort } from "../../lib/ops/exception-port"

const order = (captures: unknown[], refunds: unknown[] = [], extra = {}) => ({
  id: "order_1",
  status: "pending",
  currency_code: "EUR",
  sales_channel_id: "sc_1",
  payment_collections: [{ payments: [{ captures, refunds }] }],
  ...extra,
})

function run(
  o: any,
  port = new RecordingExceptionPort(),
  own: () => Promise<number> = async () => 0
) {
  const postPurchase = { succeededRefundMinor: jest.fn(own) }
  const res: any = { statusCode: 0, body: null }
  res.status = (s: number) => ((res.statusCode = s), res)
  res.json = (b: unknown) => ((res.body = b), res)
  const next = jest.fn()
  const req: any = {
    params: { id: "order_1" },
    scope: {
      resolve: (k: string) =>
        k === "ops_exception"
          ? port
          : k === "post_purchase"
            ? postPurchase
            : { graph: async () => ({ data: o ? [o] : [] }) },
    },
  }
  return refusePaidOrderCancel(req, res, next).then(() => ({
    port,
    res,
    next,
    postPurchase,
  }))
}

describe("cancel path match (IR-W2-103 H1)", () => {
  it.each([
    ["/admin/orders/order_1/cancel", true],
    ["/admin/orders/order_1/cancel/", true],
    ["/admin/orders/order_1/cancel?x=1", true],
    ["/admin/ORDERS/order_1/CANCEL", true],
    ["/Admin/Orders/order_1/Cancel/", true],
    ["/admin/orders/order_1/fulfillments", false],
    ["/admin/orders/order_1/cancel/extra", false],
    ["/admin/orders/cancel", false],
    [undefined, false],
    // Variants checked against Express 5 routing (B122-10): these reach the
    // route, so the guard must match them.
    ["/admin/orders/o%31/cancel", true],
    ["/admin/orders/%2e%2e/cancel", true],
    ["/admin/orders/order_1/cancel/?x=1", true],
    // Express answers 404 for these, so the guard need not match them.
    ["/admin/orders/order_1/cancel//", false],
    ["//admin/orders/order_1/cancel", false],
    ["/admin//orders/order_1/cancel", false],
    ["/admin/orders/order_1/%63ancel", false],
    ["/admin/orders/order_1/cancel;a=b", false],
  ])("%s -> %s", (url, expected) => {
    expect(isAdminOrderCancelPath(url)).toBe(expected)
  })
})

describe("paid-order cancel guard (AG-015-F01)", () => {
  it("sums captures minus refunds in minor units", () => {
    expect(
      unrefundedCapture(order([{ amount: 25.9 }], [{ amount: "10" }]))
    ).toEqual({
      captured_minor: 2590,
      refunded_minor: 1000,
      outstanding_minor: 1590,
    })
    expect(unrefundedCapture(order([], [])).outstanding_minor).toBe(0)
  })

  it("uses the currency exponent: JPY has no minor digits", () => {
    expect(
      unrefundedCapture(
        order([{ amount: 2590 }], [{ amount: 1000 }], { currency_code: "JPY" })
      )
    ).toEqual({
      captured_minor: 2590,
      refunded_minor: 1000,
      outstanding_minor: 1590,
    })
    // A fraction is not a valid JPY amount: unreadable, so the guard fails closed.
    expect(() =>
      unrefundedCapture(order([{ amount: 25.9 }], [], { currency_code: "jpy" }))
    ).toThrow()
  })

  it("sums several payment collections, payments and partial captures", () => {
    const o = {
      id: "order_1",
      currency_code: "eur",
      payment_collections: [
        {
          payments: [
            { captures: [{ amount: 10 }, { amount: 5.5 }], refunds: [] },
            { captures: [{ amount: 4 }], refunds: [{ amount: 4 }] },
          ],
        },
        {
          payments: [
            { captures: [{ amount: 6.4 }], refunds: [{ amount: 15.5 }] },
          ],
        },
      ],
    }
    expect(unrefundedCapture(o)).toEqual({
      captured_minor: 2590,
      refunded_minor: 1950,
      outstanding_minor: 640,
    })
    o.payment_collections[1].payments[0].refunds.push({ amount: 6.4 })
    expect(unrefundedCapture(o).outstanding_minor).toBe(0)
  })

  it("refuses a paid order with 409 and opens one deduped exception", async () => {
    const { port, res, next } = await run(order([{ amount: 25.9 }]))
    expect(next).not.toHaveBeenCalled()
    expect([res.statusCode, res.body.code]).toEqual([409, "refund_required"])
    expect(port.opened).toHaveLength(1)
    expect(port.opened[0]).toMatchObject({
      kind: "cancellation_conflict",
      severity: "high",
      store_id: "sc_1",
      order_id: "order_1",
      evidence: { currency: "eur", outstanding_minor: 2590 },
    })
    // A second cancel with the same port is refused again and reuses the exception.
    const again = await run(order([{ amount: 25.9 }]), port)
    expect([again.res.statusCode, again.res.body.exception_id]).toEqual([
      409,
      res.body.exception_id,
    ])
    expect(port.opened).toHaveLength(1)
  })

  it("fails closed when an amount cannot be read", async () => {
    const { res, port } = await run(order([{ amount: "not-a-number" }]))
    expect([res.statusCode, res.body.code]).toEqual([409, "payment_unreadable"])
    expect(port.opened[0].reason_code).toBe("payment_unreadable")
    expect(port.opened[0].dedupe_key).toBe(
      "order_cancel:order_1:payment_unreadable"
    )
    // Once readable, the outstanding amount opens its own exception (F1).
    await run(order([{ amount: 25.9 }]), port)
    expect(port.opened.map((e) => e.dedupe_key)).toEqual([
      "order_cancel:order_1:payment_unreadable",
      "order_cancel:order_1:refund_required",
    ])
  })

  it("passes refunded, unpaid, unknown and already cancelled orders to Medusa", async () => {
    for (const o of [
      order([{ amount: 25.9 }], [{ amount: 25.9 }]),
      order([]),
      null,
      order([{ amount: 25.9 }], [], { status: "canceled" }),
    ]) {
      const { next, port } = await run(o)
      expect(next).toHaveBeenCalled()
      expect(port.opened).toHaveLength(0)
    }
  })

  it("B185-03: counts our succeeded Stripe refunds, which Medusa never records", async () => {
    // Our refunds run through post_purchase, not Medusa's refundPayment, so
    // the order's Medusa refunds stay empty after a full refund succeeded.
    const full = await run(
      order([{ amount: 25.9 }]),
      undefined,
      async () => 2590
    )
    expect(full.next).toHaveBeenCalled()
    expect(full.port.opened).toHaveLength(0)
    expect(full.postPurchase.succeededRefundMinor).toHaveBeenCalledWith(
      "order_1",
      "eur"
    )
    // Partly refunded (ours) plus partly in Medusa: the rest is still outstanding.
    const part = await run(
      order([{ amount: 25.9 }], [{ amount: 5.9 }]),
      undefined,
      async () => 1000
    )
    expect([part.res.statusCode, part.res.body.code]).toEqual([
      409,
      "refund_required",
    ])
    expect(part.port.opened[0].evidence).toMatchObject({
      captured_minor: 2590,
      refunded_minor: 1590,
      outstanding_minor: 1000,
    })
  })

  it("B185-03: fails closed when our refunds cannot be read", async () => {
    const { res, next, port } = await run(
      order([{ amount: 25.9 }]),
      undefined,
      async () => {
        throw new Error("db down")
      }
    )
    expect(next).not.toHaveBeenCalled()
    expect([res.statusCode, res.body.code]).toEqual([409, "payment_unreadable"])
    expect(port.opened[0].reason_code).toBe("payment_unreadable")
  })

  it("uses a placeholder store scope when the order has no sales channel", () => {
    expect(
      paidCancelException({ id: "o", sales_channel_id: null }, null).store_id
    ).toBe("unscoped")
  })
})
