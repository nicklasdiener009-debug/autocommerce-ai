import { EventEmitter } from "node:events"
import {
  ORDER_BUSY_CODE,
  orderIdFor,
  orderMoneyLock,
  orderMoneyLockKey,
} from "../guards/order-money-lock"

/** Fakes only: the real lock and routes run in concurrency-load.spec.ts. */

type Graph = (c: any) => Promise<{ data: any[] }>

function fakeRes() {
  const res: any = new EventEmitter()
  res.statusCode = 200
  res.body = undefined
  res.status = (s: number) => {
    res.statusCode = s
    return res
  }
  res.json = (b: unknown) => {
    res.body = b
    res.emit("finish")
    return res
  }
  return res
}

function fakeReq(
  id: string | undefined,
  graph: Graph,
  locking: any,
  warn = jest.fn()
) {
  return {
    params: id === undefined ? {} : { id },
    scope: {
      resolve: (key: string) =>
        key === "query"
          ? { graph }
          : key === "logger"
            ? { warn }
            : key === "locking"
              ? locking
              : undefined,
    },
  } as any
}

const realLocking = () => {
  const held: string[] = []
  return {
    held,
    execute: jest.fn(async (key: string, job: () => Promise<unknown>) => {
      held.push(key)
      try {
        return await job()
      } finally {
        held.splice(held.indexOf(key), 1)
      }
    }),
  }
}

const paymentGraph: Graph = async (c) =>
  c.entity === "payment"
    ? { data: [{ id: "pay_1", payment_collection_id: "pc_1" }] }
    : { data: [{ order_id: "order_1" }] }

describe("orderIdFor", () => {
  it("uses the route id for an order", async () => {
    const graph = jest.fn()
    expect(await orderIdFor(fakeReq("order_9", graph, null), "order")).toBe(
      "order_9"
    )
    expect(graph).not.toHaveBeenCalled()
  })

  it("maps a payment to its order through the collection link", async () => {
    expect(
      await orderIdFor(fakeReq("pay_1", paymentGraph, null), "payment")
    ).toBe("order_1")
  })

  it("answers null for a missing id, payment, collection or link", async () => {
    expect(await orderIdFor(fakeReq(undefined, jest.fn(), null), "order")).toBe(
      null
    )
    expect(
      await orderIdFor(
        fakeReq("pay_x", async () => ({ data: [] }), null),
        "payment"
      )
    ).toBe(null)
    expect(
      await orderIdFor(
        fakeReq(
          "pay_1",
          async (c) =>
            c.entity === "payment" ? { data: [{ id: "pay_1" }] } : { data: [] },
          null
        ),
        "payment"
      )
    ).toBe(null)
    expect(
      await orderIdFor(
        fakeReq(
          "pay_1",
          async (c) =>
            c.entity === "payment"
              ? { data: [{ id: "pay_1", payment_collection_id: "pc_1" }] }
              : { data: [] },
          null
        ),
        "payment"
      )
    ).toBe(null)
  })
})

describe("orderMoneyLock", () => {
  it("holds the order's lock until the response is sent", async () => {
    const locking = realLocking()
    const res = fakeRes()
    let heldDuringRoute: string[] = []
    const next = jest.fn(() => {
      heldDuringRoute = [...locking.held]
      setTimeout(() => res.emit("finish"), 5)
    })
    await orderMoneyLock("payment")(
      fakeReq("pay_1", paymentGraph, locking),
      res,
      next
    )
    expect(next).toHaveBeenCalledTimes(1)
    expect(heldDuringRoute).toEqual([orderMoneyLockKey("order_1")])
    expect(locking.held).toEqual([])
  })

  it("also releases when the connection closes", async () => {
    const locking = realLocking()
    const res = fakeRes()
    await orderMoneyLock("order")(
      fakeReq("order_1", jest.fn(), locking),
      res,
      () => res.emit("close")
    )
    expect(locking.held).toEqual([])
  })

  it("lets Medusa answer for an unknown payment, without a lock", async () => {
    const locking = realLocking()
    const next = jest.fn()
    await orderMoneyLock("payment")(
      fakeReq("pay_x", async () => ({ data: [] }), locking),
      fakeRes(),
      next
    )
    expect(next).toHaveBeenCalledTimes(1)
    expect(locking.execute).not.toHaveBeenCalled()
  })

  it("fails closed with 503 when the order cannot be looked up", async () => {
    const warn = jest.fn()
    const res = fakeRes()
    const next = jest.fn()
    await orderMoneyLock("payment")(
      fakeReq(
        "pay_1",
        async () => {
          throw new Error("db down")
        },
        realLocking(),
        warn
      ),
      res,
      next
    )
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(503)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("lookup_failed"))
  })

  it("answers 409 order_busy when the lock is not free in time", async () => {
    const warn = jest.fn()
    const res = fakeRes()
    const next = jest.fn()
    const locking = {
      execute: jest.fn(async () => {
        throw new Error("Timed-out acquiring lock")
      }),
    }
    await orderMoneyLock("order")(
      fakeReq("order_1", jest.fn(), locking, warn),
      res,
      next
    )
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(409)
    expect(res.body.code).toBe(ORDER_BUSY_CODE)
    expect(locking.execute).toHaveBeenCalledWith(
      "ac:order-money:order_1",
      expect.any(Function),
      { timeout: 20 }
    )
  })

  it("keeps the route's own answer when the lock is lost mid-route", async () => {
    const warn = jest.fn()
    const res = fakeRes()
    const locking = {
      execute: jest.fn(async (_k: string, job: () => Promise<void>) => {
        void job()
        throw new Error("Lost the lock")
      }),
    }
    const next = jest.fn()
    await orderMoneyLock("order")(
      fakeReq("order_1", jest.fn(), locking, warn),
      res,
      next
    )
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.body).toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("lock_lost"))
  })
})
