import {
  OrderBusyError,
  executeWithKeys,
  isLockTimeout,
  orderLockKeys,
  orderMoneyLockKey,
  withOrderMoneyLock,
} from "../order-lock"

const noCarts = { graph: async () => ({ data: [] as any[] }) }
const scope = (execute: any, query: any = noCarts) => ({
  resolve: (k: string) =>
    k === "locking" ? { execute } : k === "query" ? query : undefined,
})

describe("orderLockKeys and executeWithKeys (AG-015-12b)", () => {
  it("order key first, then the order's carts, deduplicated and sorted", async () => {
    const graph = jest.fn(async () => ({
      data: [
        { cart_id: "cart_b" },
        { cart_id: "cart_a" },
        { cart_id: "cart_b" },
        {},
      ],
    }))
    expect(await orderLockKeys({ graph }, "order_1")).toEqual([
      orderMoneyLockKey("order_1"),
      "cart_a",
      "cart_b",
    ])
    expect(graph).toHaveBeenCalledWith({
      entity: "order_cart",
      fields: ["cart_id"],
      filters: { order_id: "order_1" },
    })
  })

  it("takes keys one after another and runs the job inside all of them", async () => {
    const order: string[] = []
    const execute = jest.fn(async (k: string, job: () => Promise<unknown>) => {
      order.push(`+${k}`)
      try {
        return await job()
      } finally {
        order.push(`-${k}`)
      }
    })
    expect(
      await executeWithKeys(
        { execute } as any,
        ["a", "b"],
        async () => {
          order.push("job")
          return 3
        },
        5
      )
    ).toBe(3)
    expect(order).toEqual(["+a", "+b", "job", "-b", "-a"])
    expect(execute).toHaveBeenCalledWith("b", expect.any(Function), {
      timeout: 5,
      expire: 60,
    })
  })

  it("withOrderMoneyLock: busy on the cart key is OrderBusyError, job not run", async () => {
    const job = jest.fn(async () => 1)
    const execute = jest.fn(async (k: string, j: () => Promise<unknown>) => {
      if (k === "cart_1") throw new Error("Timed-out acquiring lock.")
      return j()
    })
    const query = { graph: async () => ({ data: [{ cart_id: "cart_1" }] }) }
    await expect(
      withOrderMoneyLock(scope(execute, query), "order_1", job)
    ).rejects.toBeInstanceOf(OrderBusyError)
    expect(job).not.toHaveBeenCalled()
  })

  it("passes an explicit lease, ORDER_LOCK_LEASE_SECONDS (IR-W2-59)", async () => {
    process.env.ORDER_LOCK_LEASE_SECONDS = "7"
    try {
      const execute = jest.fn(async (_k: string, j: () => Promise<unknown>) =>
        j()
      )
      await withOrderMoneyLock(scope(execute), "order_1", async () => 1)
      expect(execute).toHaveBeenCalledWith(
        orderMoneyLockKey("order_1"),
        expect.any(Function),
        { timeout: 20, expire: 7 }
      )
    } finally {
      delete process.env.ORDER_LOCK_LEASE_SECONDS
    }
  })

  it("withOrderMoneyLock: a failed cart lookup runs nothing", async () => {
    const execute = jest.fn()
    const query = {
      graph: async () => {
        throw new Error("db down")
      },
    }
    await expect(
      withOrderMoneyLock(scope(execute, query), "order_1", async () => 1)
    ).rejects.toThrow("db down")
    expect(execute).not.toHaveBeenCalled()
  })
})

describe("withOrderMoneyLock", () => {
  it("runs the job under the order's key", async () => {
    const execute = jest.fn(async (_k, job) => job())
    expect(
      await withOrderMoneyLock(scope(execute), "order_1", async () => 7)
    ).toBe(7)
    expect(execute).toHaveBeenCalledWith(
      orderMoneyLockKey("order_1"),
      expect.any(Function),
      { timeout: 20, expire: 60 }
    )
  })

  it("turns the lock timeout into OrderBusyError", async () => {
    const execute = jest.fn(async () => {
      throw new Error("Timed-out acquiring lock.")
    })
    await expect(
      withOrderMoneyLock(scope(execute), "order_1", async () => 1)
    ).rejects.toBeInstanceOf(OrderBusyError)
  })

  it("rethrows other errors, and errors of the job itself", async () => {
    const down = jest.fn(async () => {
      throw new Error("redis down")
    })
    await expect(
      withOrderMoneyLock(scope(down), "order_1", async () => 1)
    ).rejects.toThrow("redis down")
    const run = jest.fn(async (_k, job) => job())
    await expect(
      withOrderMoneyLock(scope(run), "order_1", async () => {
        throw new Error("Timed-out acquiring lock.")
      })
    ).rejects.not.toBeInstanceOf(OrderBusyError)
  })

  it("recognises only the library's timeout", () => {
    expect(isLockTimeout(new Error("Timed-out acquiring lock."))).toBe(true)
    expect(isLockTimeout(new Error("other"))).toBe(false)
    expect(isLockTimeout(undefined)).toBe(false)
  })
})
