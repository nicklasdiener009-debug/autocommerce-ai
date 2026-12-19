import { Writable } from "node:stream"
import middlewares from "../../middlewares"
import {
  isAdminPaymentRefundPath,
  refuseHeldPaymentRefund,
} from "../refund-hold"

/**
 * IR-W2-131: Medusa's admin payment refund route is held while a
 * shipment_after_cancel exception is open on the payment's order.
 */

type Graph = (c: any) => Promise<{ data: any[] }>
const paymentOf =
  (order_id: string | null): Graph =>
  async (c) => ({
    data:
      c.entity === "payment"
        ? [{ id: "pay_1", payment_collection_id: "pc_1" }]
        : order_id
          ? [{ order_id }]
          : [],
  })

function call(
  opts: {
    url?: string
    method?: string
    graph?: Graph
    exceptions?: unknown
    locking?: boolean
  } = {}
) {
  const warn = jest.fn()
  const listOpen = jest.fn()
  const req: any = {
    method: opts.method ?? "POST",
    originalUrl: opts.url ?? "/admin/payments/pay_1/refund",
    params: { id: "pay_1" },
    body: {},
    socket: {},
    scope: {
      resolve: (k: string) => {
        if (k === "query") return { graph: opts.graph ?? paymentOf("order_1") }
        if (k === "logger") return { warn }
        if (k === "ops_exception") return opts.exceptions
        if (k === "locking" && opts.locking)
          return {
            execute: async (_k: unknown, fn: () => unknown) => fn(),
          }
        throw new Error(`not registered: ${k}`)
      },
    },
  }
  const res: any = {
    statusCode: 200,
    body: undefined,
    on: () => res,
    once: () => res,
    status(s: number) {
      res.statusCode = s
      return res
    },
    json(b: unknown) {
      res.body = b
      res.writableEnded = true
      res.end()
      return res
    },
    end: () => undefined,
  }
  const next = jest.fn()
  return { req, res, next, warn, listOpen }
}

const holding = (ids: string[]) => ({
  listOpenForOrder: jest.fn(async () => ids.map((id) => ({ id }))),
})

describe("refuseHeldPaymentRefund", () => {
  it("answers 409 refund_held with the exception id while the hold is open", async () => {
    const exceptions = holding(["exc_7"])
    const c = call({ exceptions })
    await refuseHeldPaymentRefund(c.req, c.res, c.next)
    expect(c.next).not.toHaveBeenCalled()
    expect(c.res.statusCode).toBe(409)
    expect(c.res.body).toMatchObject({
      code: "refund_held",
      exception_id: "exc_7",
    })
    expect(exceptions.listOpenForOrder).toHaveBeenCalledWith("order_1", {
      kind: "cancellation_conflict",
      reason_code: "shipment_after_cancel",
    })
  })

  it("passes when no hold is open, for other payment routes and for unknown payments", async () => {
    for (const c of [
      call({ exceptions: holding([]) }),
      call({
        exceptions: holding(["x"]),
        url: "/admin/payments/pay_1/capture",
      }),
      call({ exceptions: holding(["x"]), method: "DELETE" }),
      call({ exceptions: holding(["x"]), graph: async () => ({ data: [] }) }),
    ]) {
      await refuseHeldPaymentRefund(c.req, c.res, c.next)
      expect(c.next).toHaveBeenCalledTimes(1)
      expect(c.res.statusCode).toBe(200)
    }
  })

  it("fails closed with 503 when the hold cannot be read", async () => {
    const c = call({
      exceptions: {
        listOpenForOrder: jest.fn(async () => {
          throw new Error("db down")
        }),
      },
    })
    await refuseHeldPaymentRefund(c.req, c.res, c.next)
    expect(c.next).not.toHaveBeenCalled()
    expect(c.res.statusCode).toBe(503)
  })

  it("matches the refund path as Express routes it", () => {
    expect(isAdminPaymentRefundPath("/admin/payments/pay_1/refund")).toBe(true)
    expect(isAdminPaymentRefundPath("/admin/PAYMENTS/pay_1/Refund/")).toBe(true)
    expect(isAdminPaymentRefundPath("/admin/payments/pay_1/refund?x=1")).toBe(
      true
    )
    expect(isAdminPaymentRefundPath("/admin/payments/pay_1/capture")).toBe(
      false
    )
  })
})

describe("middleware wiring (IR-W2-131)", () => {
  it("POST /admin/payments/:id/refund is refused under the order lock while the hold is open", async () => {
    const entry = (middlewares as any).routes.find(
      (r: any) => r.matcher === "/admin/payments/:id/*"
    )
    expect(entry).toBeDefined()
    const lock = entry.middlewares[entry.middlewares.length - 1]
    const c = call({ exceptions: holding(["exc_7"]), locking: true })
    // The lock watches the response stream: give it a real Writable.
    const res: any = new Writable({ write: (_c, _e, cb) => cb() })
    res.statusCode = 200
    res.status = (s: number) => ((res.statusCode = s), res)
    res.json = (b: unknown) => ((res.body = b), res.end(), res)
    c.res = res
    await lock(c.req, c.res, c.next)
    expect(c.next).not.toHaveBeenCalled()
    expect(c.res.statusCode).toBe(409)
    expect(c.res.body).toMatchObject({ code: "refund_held" })
  })
})
