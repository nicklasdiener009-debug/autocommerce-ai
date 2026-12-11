import {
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

function run(o: any) {
  const port = new RecordingExceptionPort()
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
          : { graph: async () => ({ data: o ? [o] : [] }) },
    },
  }
  return refusePaidOrderCancel(req, res, next).then(() => ({
    port,
    res,
    next,
  }))
}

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
  })

  it("fails closed when an amount cannot be read", async () => {
    const { res, port } = await run(order([{ amount: "not-a-number" }]))
    expect([res.statusCode, res.body.code]).toEqual([409, "payment_unreadable"])
    expect(port.opened[0].reason_code).toBe("payment_unreadable")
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

  it("uses a placeholder store scope when the order has no sales channel", () => {
    expect(
      paidCancelException({ id: "o", sales_channel_id: null }, null).store_id
    ).toBe("unscoped")
  })
})
