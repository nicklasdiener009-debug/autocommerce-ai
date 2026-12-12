import {
  OrderBusyError,
  isLockTimeout,
  orderMoneyLockKey,
  withOrderMoneyLock,
} from "../order-lock"

const scope = (execute: any) => ({
  resolve: (k: string) => (k === "locking" ? { execute } : undefined),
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
      { timeout: 20 }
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
