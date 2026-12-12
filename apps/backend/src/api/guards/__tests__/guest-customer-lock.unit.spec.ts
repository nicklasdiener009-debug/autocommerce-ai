import { guestCustomerLockKey } from "../guest-customer-lock"

describe("guestCustomerLockKey", () => {
  it("canonicalises case and spaces", () => {
    expect(guestCustomerLockKey({ email: "  Jan@Example.NL " })).toBe(
      "ac:guest-customer:jan@example.nl"
    )
  })
  it.each([{}, null, undefined, { email: 5 }, { email: "  " }])(
    "no key for %p",
    (b) => expect(guestCustomerLockKey(b)).toBeNull()
  )
})

import { Writable } from "node:stream"
import { guestCustomerLock } from "../guest-customer-lock"

function setup(
  execute: (k: string, job: () => Promise<void>, a: any) => Promise<void>,
  body: unknown = { email: "a@b.nl" }
) {
  const warn = jest.fn()
  const res: any = new Writable({ write: (_c, _e, cb) => cb() })
  res.status = jest.fn(() => res)
  res.json = jest.fn(() => res)
  const req: any = {
    body,
    socket: {},
    scope: {
      resolve: (k: string) => (k === "locking" ? { execute } : { warn }),
    },
  }
  const next = jest.fn()
  return { req, res, next }
}

describe("guestCustomerLock", () => {
  it("passes an explicit expire above max hold", async () => {
    let args: any
    const { req, res, next } = setup(async (_k, job, a) => {
      args = a
      const p = job()
      res.end()
      await p
    })
    await guestCustomerLock(req, res, next)
    expect(args.expire).toBeGreaterThan(60)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it("keeps the lock when the client aborts, frees it when the route ends", async () => {
    let released = false
    const { req, res, next } = setup(async (_k, job) => {
      await job()
      released = true
    })
    const p = guestCustomerLock(req, res, next)
    await new Promise((r) => setTimeout(r, 20))
    expect(next).toHaveBeenCalled()
    res.destroy()
    await new Promise((r) => setTimeout(r, 50))
    expect(released).toBe(false)
    res.end()
    await p
    expect(released).toBe(true)
  })

  it("answers 409 customer_busy on a lock timeout", async () => {
    const { req, res, next } = setup(async () => {
      throw new Error("Timed-out acquiring lock.")
    })
    await guestCustomerLock(req, res, next)
    expect(res.status).toHaveBeenCalledWith(409)
    expect(next).not.toHaveBeenCalled()
  })

  it("fails open on another locking error", async () => {
    const { req, res, next } = setup(async () => {
      throw new Error("redis down")
    })
    await guestCustomerLock(req, res, next)
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalled()
  })
})
