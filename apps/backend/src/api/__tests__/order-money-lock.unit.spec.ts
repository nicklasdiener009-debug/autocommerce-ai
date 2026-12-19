import http from "node:http"
import type { AddressInfo } from "node:net"
import {
  ORDER_BUSY_CODE,
  orderIdFor,
  orderMoneyLock,
  orderMoneyLockKey,
  type OrderTarget,
} from "../guards/order-money-lock"

/**
 * Real HTTP sockets (so client aborts are real), fake query and locking.
 * The real Redis lock and Medusa routes run in concurrency-load.spec.ts.
 */

type Graph = (c: any) => Promise<{ data: any[] }>
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms))
/**
 * Waits for a condition instead of a fixed sleep (B126-06): under a loaded
 * full unit run the middleware can need more than a fixed 50 ms to reach the
 * route, so fixed sleeps made these tests flaky. Fails after `ms`.
 */
async function until(cond: () => boolean, ms = 5000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error("until: condition not met")
    await new Promise((r) => setImmediate(r))
  }
}

function fakeLocking(
  opts: { gate?: Promise<void>; fail?: Error; busy?: string } = {}
) {
  const held: string[] = []
  return {
    held,
    execute: jest.fn(async (key: string, job: () => Promise<unknown>) => {
      if (opts.gate) await opts.gate
      if (opts.fail) throw opts.fail
      if (key === opts.busy) throw new Error("Timed-out acquiring lock.")
      held.push(key)
      try {
        return await job()
      } finally {
        held.splice(held.indexOf(key), 1)
      }
    }),
  }
}

type Route = (req: any, res: any) => void

/** Serves one middleware + route; `next` runs the route. */
async function serve(
  target: OrderTarget,
  graph: Graph,
  locking: any,
  route: Route,
  body?: unknown,
  inside: any[] = []
) {
  const warn = jest.fn()
  const nextCalls: number[] = []
  const done: Promise<void>[] = []
  /** Server-side responses whose connection closed before they ended. */
  const aborted: number[] = []
  const server = http.createServer((req: any, res: any) => {
    res.on("close", () => {
      if (!res.writableFinished) aborted.push(Date.now())
    })
    req.params = { id: "x_1" }
    req.body = body
    req.scope = {
      resolve: (k: string) =>
        k === "query"
          ? { graph }
          : k === "logger"
            ? { warn }
            : k === "locking"
              ? locking
              : undefined,
    }
    res.status = (s: number) => {
      res.statusCode = s
      return res
    }
    res.json = (b: unknown) => {
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify(b))
      return res
    }
    done.push(
      orderMoneyLock(target, inside)(req, res, (err?: unknown) => {
        if (err) {
          res.statusCode = 500
          res.end(JSON.stringify({ error: String(err) }))
          return
        }
        nextCalls.push(Date.now())
        route(req, res)
      })
    )
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const port = (server.address() as AddressInfo).port
  const call = () => {
    const req = http.request({ port, method: "POST", path: "/" })
    const response = new Promise<{ status: number; body: any }>(
      (resolve, reject) => {
        req.on("response", (res) => {
          let raw = ""
          res.on("data", (c) => (raw += c))
          res.on("end", () =>
            resolve({ status: res.statusCode!, body: raw && JSON.parse(raw) })
          )
        })
        req.on("error", reject)
      }
    )
    req.end()
    return { req, response }
  }
  const close = async () => {
    await Promise.all(done)
    server.closeAllConnections?.()
    await new Promise((r) => server.close(r))
  }
  return { call, warn, nextCalls, done, aborted, close }
}

const orderGraph: Graph = async () => ({ data: [] })
const ok: Route = (_req, res) => res.json({ ok: true })

afterEach(() => {
  delete process.env.ORDER_LOCK_MAX_HOLD_SECONDS
})

describe("orderIdFor", () => {
  const req = (graph: Graph, params: any = { id: "x_1" }, body?: any) =>
    ({ params, body, scope: { resolve: () => ({ graph }) } }) as any

  it("order: the route id, no lookup", async () => {
    const graph = jest.fn()
    expect(await orderIdFor(req(graph), "order")).toBe("x_1")
    expect(graph).not.toHaveBeenCalled()
    expect(await orderIdFor(req(graph, {}), "order")).toBeUndefined()
  })

  it("body_order: the body's order_id", async () => {
    const graph = jest.fn()
    expect(
      await orderIdFor(req(graph, {}, { order_id: "order_1" }), "body_order")
    ).toBe("order_1")
    expect(await orderIdFor(req(graph, {}, {}), "body_order")).toBeUndefined()
    expect(
      await orderIdFor(req(graph, {}, undefined), "body_order")
    ).toBeUndefined()
  })

  it.each([
    ["claim", "order_claim"],
    ["exchange", "order_exchange"],
    ["return", "return"],
  ] as const)("%s: its order_id", async (target, entity) => {
    const seen: string[] = []
    const g =
      (data: any[]): Graph =>
      async (c) => {
        seen.push(c.entity)
        return { data }
      }
    expect(
      await orderIdFor(req(g([{ id: "x_1", order_id: "order_1" }])), target)
    ).toBe("order_1")
    expect(seen).toEqual([entity])
    expect(await orderIdFor(req(g([])), target)).toBeUndefined()
    expect(await orderIdFor(req(g([{ id: "x_1" }])), target)).toBeNull()
  })

  it("payment: through its collection's order link", async () => {
    const g =
      (payment: any[], links: any[]): Graph =>
      async (c) => ({ data: c.entity === "payment" ? payment : links })
    const pay = [{ id: "x_1", payment_collection_id: "pc_1" }]
    expect(
      await orderIdFor(req(g(pay, [{ order_id: "order_1" }])), "payment")
    ).toBe("order_1")
    expect(await orderIdFor(req(g([], [])), "payment")).toBeUndefined()
    expect(await orderIdFor(req(g([{ id: "x_1" }], [])), "payment")).toBeNull()
    expect(await orderIdFor(req(g(pay, [])), "payment")).toBeNull()
  })

  it("payment_collection: its order link", async () => {
    const g =
      (pc: any[], links: any[]): Graph =>
      async (c) => ({ data: c.entity === "payment_collection" ? pc : links })
    expect(
      await orderIdFor(
        req(g([{ id: "x_1" }], [{ order_id: "order_1" }])),
        "payment_collection"
      )
    ).toBe("order_1")
    expect(
      await orderIdFor(req(g([], [])), "payment_collection")
    ).toBeUndefined()
    expect(
      await orderIdFor(req(g([{ id: "x_1" }], [])), "payment_collection")
    ).toBeNull()
  })
})

describe("orderIdFor fulfillment (AG-015-12b)", () => {
  const req = (graph: Graph) =>
    ({ params: { id: "ful_1" }, scope: { resolve: () => ({ graph }) } }) as any
  const g =
    (by: Record<string, any[]>): Graph =>
    async (c) => ({ data: by[c.entity] ?? [] })

  it("an order's fulfilment: its order link", async () => {
    expect(
      await orderIdFor(
        req(g({ order_fulfillment: [{ order_id: "order_1" }] })),
        "fulfillment"
      )
    ).toBe("order_1")
  })

  it("a return's fulfilment: the return's order", async () => {
    expect(
      await orderIdFor(
        req(
          g({
            fulfillment: [{ id: "ful_1" }],
            return_fulfillment: [{ return_id: "ret_1" }],
            return: [{ id: "ret_1", order_id: "order_2" }],
          })
        ),
        "fulfillment"
      )
    ).toBe("order_2")
  })

  it("unknown: undefined; linked to no order: null", async () => {
    expect(await orderIdFor(req(g({})), "fulfillment")).toBeUndefined()
    expect(
      await orderIdFor(
        req(g({ fulfillment: [{ id: "ful_1" }] })),
        "fulfillment"
      )
    ).toBeNull()
    expect(
      await orderIdFor(
        req(
          g({
            fulfillment: [{ id: "ful_1" }],
            return_fulfillment: [{ return_id: "ret_1" }],
            return: [{ id: "ret_1" }],
          })
        ),
        "fulfillment"
      )
    ).toBeNull()
  })
})

describe("orderMoneyLock with the order's cart (AG-015-12b)", () => {
  const cartGraph: Graph = async (c) => ({
    data: c.entity === "order_cart" ? [{ cart_id: "cart_1" }] : [],
  })

  it("takes the order key, then the cart key the webhook capture holds", async () => {
    const locking = fakeLocking()
    let heldInRoute: string[] = []
    const s = await serve("order", cartGraph, locking, (_req, res) => {
      heldInRoute = [...locking.held]
      res.json({ ok: true })
    })
    expect((await s.call().response).status).toBe(200)
    await s.close()
    expect(heldInRoute).toEqual([orderMoneyLockKey("x_1"), "cart_1"])
    expect(locking.execute.mock.calls.map((c) => c[0])).toEqual([
      orderMoneyLockKey("x_1"),
      "cart_1",
    ])
    expect(locking.held).toEqual([])
  })

  it("answers 409 order_busy while a webhook holds the cart, route not run", async () => {
    const locking = fakeLocking({ busy: "cart_1" })
    const s = await serve("order", cartGraph, locking, ok)
    const r = await s.call().response
    await s.close()
    expect(r.status).toBe(409)
    expect(r.body.code).toBe(ORDER_BUSY_CODE)
    expect(s.nextCalls).toHaveLength(0)
    expect(locking.held).toEqual([])
  })

  it("fails closed with 503 when the cart lookup fails", async () => {
    const locking = fakeLocking()
    const s = await serve(
      "order",
      async () => {
        throw new Error("db down")
      },
      locking,
      ok
    )
    const r = await s.call().response
    await s.close()
    expect(r.status).toBe(503)
    expect(s.nextCalls).toHaveLength(0)
    expect(locking.execute).not.toHaveBeenCalled()
  })
})

describe("orderMoneyLock inside checks (IR-W2-51 F4)", () => {
  it("runs the check under every key, before the route", async () => {
    const locking = fakeLocking()
    const seen: string[][] = []
    const check = (_req: any, _res: any, next: any) => {
      seen.push([...locking.held])
      next()
    }
    const s = await serve("order", orderGraph, locking, ok, undefined, [check])
    expect((await s.call().response).status).toBe(200)
    await s.close()
    expect(seen).toEqual([[orderMoneyLockKey("x_1")]])
    expect(s.nextCalls).toHaveLength(1)
  })

  it("a check's own answer ends the request and releases the lock", async () => {
    const locking = fakeLocking()
    const refuse = (_req: any, res: any) =>
      res.status(409).json({ code: "refund_required" })
    const s = await serve("order", orderGraph, locking, ok, undefined, [refuse])
    const r = await s.call().response
    await Promise.all(s.done)
    await s.close()
    expect(r).toEqual({ status: 409, body: { code: "refund_required" } })
    expect(s.nextCalls).toHaveLength(0)
    expect(locking.held).toEqual([])
  })

  it("a failing check goes to the error handler, not the route", async () => {
    const locking = fakeLocking()
    const boom = async () => {
      throw new Error("boom")
    }
    const s = await serve("order", orderGraph, locking, ok, undefined, [boom])
    const r = await s.call().response
    await Promise.all(s.done)
    await s.close()
    expect(r.status).toBe(500)
    expect(s.nextCalls).toHaveLength(0)
    expect(locking.held).toEqual([])
  })
})

describe("orderMoneyLock", () => {
  it("holds the order's lock while the route runs and releases it after", async () => {
    const locking = fakeLocking()
    let heldInRoute: string[] = []
    const s = await serve("order", orderGraph, locking, (req, res) => {
      heldInRoute = [...locking.held]
      setTimeout(() => res.json({ ok: true }), 30)
    })
    const r = await s.call().response
    await s.close()
    expect(r).toEqual({ status: 200, body: { ok: true } })
    expect(heldInRoute).toEqual([orderMoneyLockKey("x_1")])
    expect(locking.held).toEqual([])
  })

  it("does not run the route for a client that left while waiting (F1)", async () => {
    let open!: () => void
    const locking = fakeLocking({ gate: new Promise((r) => (open = r)) })
    const s = await serve("order", orderGraph, locking, ok)
    const { req, response } = s.call()
    response.catch(() => undefined)
    // Waiting for the lock: the gate holds execute.
    await until(() => locking.execute.mock.calls.length === 1)
    req.destroy()
    await until(() => s.aborted.length === 1)
    open()
    await Promise.all(s.done)
    await s.close()
    expect(s.nextCalls).toHaveLength(0)
    expect(locking.held).toEqual([])
    expect(s.warn).toHaveBeenCalledWith(expect.stringContaining("client_gone"))
  })

  // B126-06: also with a lookup slower than the old fixed 50 ms sleep (the
  // full-run flake), so the test does not depend on how fast the guard is.
  it.each([0, 120])(
    "keeps the lock after a client abort until the route ends (F2, lookup %i ms)",
    async (lookupMs) => {
      const locking = fakeLocking()
      let finishRoute!: () => void
      const slowGraph: Graph = async () => {
        await tick(lookupMs)
        return { data: [] }
      }
      const s = await serve("order", slowGraph, locking, (_req, res) => {
        finishRoute = () => res.json({ ok: true })
      })
      const { req, response } = s.call()
      response.catch(() => undefined)
      await until(() => s.nextCalls.length === 1)
      req.destroy()
      // The server has seen the abort (and its close handlers have run).
      await until(() => s.aborted.length === 1)
      await tick(20)
      // The workflow still runs: the lock must still be held.
      expect(locking.held).toEqual([orderMoneyLockKey("x_1")])
      finishRoute()
      await Promise.all(s.done)
      expect(locking.held).toEqual([])
      await s.close()
    }
  )

  it("releases after the maximum hold when the route never ends", async () => {
    process.env.ORDER_LOCK_MAX_HOLD_SECONDS = "1"
    const locking = fakeLocking()
    let finishRoute!: () => void
    const s = await serve("order", orderGraph, locking, (_req, res) => {
      finishRoute = () => res.json({ ok: true })
    })
    const { req, response } = s.call()
    response.catch(() => undefined)
    await until(() => s.nextCalls.length === 1)
    req.destroy()
    await Promise.all(s.done)
    expect(locking.held).toEqual([])
    expect(s.warn).toHaveBeenCalledWith(
      expect.stringContaining("max_hold_reached")
    )
    finishRoute()
    await s.close()
  })

  it("lets Medusa answer for an unknown target, without a lock", async () => {
    const locking = fakeLocking()
    const s = await serve("payment", async () => ({ data: [] }), locking, ok)
    expect((await s.call().response).status).toBe(200)
    await s.close()
    expect(locking.execute).not.toHaveBeenCalled()
  })

  it("refuses a target that belongs to no order (F6)", async () => {
    const locking = fakeLocking()
    const s = await serve(
      "return",
      async () => ({ data: [{ id: "x_1" }] }),
      locking,
      ok
    )
    const r = await s.call().response
    await s.close()
    expect(r.status).toBe(409)
    expect(r.body.code).toBe("order_not_found")
    expect(s.nextCalls).toHaveLength(0)
    expect(locking.execute).not.toHaveBeenCalled()
  })

  it("fails closed with 503 when the order cannot be looked up", async () => {
    const s = await serve(
      "payment",
      async () => {
        throw new Error("db down")
      },
      fakeLocking(),
      ok
    )
    const r = await s.call().response
    await s.close()
    expect(r.status).toBe(503)
    expect(s.nextCalls).toHaveLength(0)
    expect(s.warn).toHaveBeenCalledWith(
      expect.stringContaining("lookup_failed")
    )
  })

  it("answers 409 order_busy on the lock timeout", async () => {
    const locking = fakeLocking({
      fail: new Error("Timed-out acquiring lock."),
    })
    const s = await serve("order", orderGraph, locking, ok)
    const r = await s.call().response
    await s.close()
    expect(r.status).toBe(409)
    expect(r.body.code).toBe(ORDER_BUSY_CODE)
    expect(s.nextCalls).toHaveLength(0)
    expect(locking.execute).toHaveBeenCalledWith(
      "ac:order-money:x_1",
      expect.any(Function),
      { timeout: 20, expire: 60 }
    )
  })

  it("answers 503 when locking itself fails (F5)", async () => {
    const locking = fakeLocking({ fail: new Error("ECONNREFUSED redis") })
    const s = await serve("order", orderGraph, locking, ok)
    const r = await s.call().response
    await s.close()
    expect(r.status).toBe(503)
    expect(s.nextCalls).toHaveLength(0)
    expect(s.warn).toHaveBeenCalledWith(expect.stringContaining("unavailable"))
  })

  it("keeps the route's own answer when the lock is lost mid-route", async () => {
    const locking = {
      execute: jest.fn(async (_k: string, job: () => Promise<void>) => {
        await job()
        throw new Error("Lost the lock")
      }),
    }
    const s = await serve("order", orderGraph, locking, ok)
    const r = await s.call().response
    await s.close()
    expect(r.status).toBe(200)
    expect(s.warn).toHaveBeenCalledWith(expect.stringContaining("lock_lost"))
  })
})
