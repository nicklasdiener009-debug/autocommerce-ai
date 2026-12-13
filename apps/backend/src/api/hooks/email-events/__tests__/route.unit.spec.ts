import {
  emailEventsRateLimit,
  POST,
  resetEmailEventsReplayCache,
} from "../route"
import { StoreLaunchError } from "../../../../modules/store-launch/errors"
import { STORE_LAUNCH_MODULE } from "../../../../modules/store-launch/setup"
import { signEmailEvents } from "../../../../lib/email/bounce-events"
import { MARKETING_OPS_MODULE } from "../../../../modules/marketing-ops"

const SECRET = "s".repeat(40)
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }

function call(
  body: unknown,
  opts: { sign?: boolean; header?: string; ops?: any; stores?: any } = {}
) {
  const raw = JSON.stringify(body)
  const header =
    opts.header ??
    (opts.sign === false
      ? undefined
      : signEmailEvents(SECRET, Math.floor(Date.now() / 1000), raw))
  const res: any = {}
  res.status = (c: number) => ((res.statusCode = c), res)
  res.json = (b: unknown) => ((res.body = b), res)
  const ops = opts.ops ?? { suppress: jest.fn(async () => ({ created: true })) }
  const stores =
    opts.stores === undefined
      ? { getStore: jest.fn(async (id: string) => ({ id })) }
      : opts.stores
  const req: any = {
    body,
    rawBody: Buffer.from(raw),
    headers: { "x-ac-signature": header },
    scope: {
      resolve: (k: string) =>
        k === MARKETING_OPS_MODULE
          ? ops
          : k === STORE_LAUNCH_MODULE
            ? (stores ?? undefined)
            : logger,
    },
  }
  return POST(req, res).then(() => ({ res, ops, stores, header }))
}

const events = {
  events: [
    {
      type: "bounce",
      bounce_type: "hard",
      store_id: "st_1",
      address: "A@Example.com",
    },
    { type: "complaint", store_id: "st_1", address: "b@example.com" },
    {
      type: "bounce",
      bounce_type: "soft",
      store_id: "st_1",
      address: "c@example.com",
    },
  ],
}

describe("POST /hooks/email-events", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.AC_EMAIL_EVENTS_SECRET = SECRET
    process.env.AC_ENVIRONMENT = "test"
    resetEmailEventsReplayCache()
  })
  afterAll(() => {
    delete process.env.AC_EMAIL_EVENTS_SECRET
  })

  it("fails closed without a secret", async () => {
    delete process.env.AC_EMAIL_EVENTS_SECRET
    const { res, ops } = await call(events)
    expect(res.statusCode).toBe(503)
    expect(ops.suppress).not.toHaveBeenCalled()
  })
  it("refuses a missing or bad signature", async () => {
    for (const o of [{ sign: false }, { header: "t=1,v1=" + "0".repeat(64) }]) {
      const { res, ops } = await call(events, o)
      expect(res.statusCode).toBe(401)
      expect(ops.suppress).not.toHaveBeenCalled()
    }
  })
  it("suppresses hard bounces and complaints, skips soft, logs no address", async () => {
    const { res, ops } = await call(events)
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({
      suppressed: 2,
      already: 0,
      invalid: 0,
      unknown_store: 0,
      ignored: 1,
    })
    expect(ops.suppress).toHaveBeenCalledTimes(2)
    const [store, key, reason, actor] = ops.suppress.mock.calls[0]
    expect(store).toBe("st_1")
    expect(key).toMatch(/^msub_[0-9a-f]{64}$/)
    expect(reason).toBe("hard_bounce")
    expect(actor).toEqual({ type: "system", id: "email-events" })
    expect(ops.suppress.mock.calls[1][2]).toBe("complaint")
    const logged = logger.info.mock.calls.map((c) => c[0]).join("\n")
    expect(logged).toContain("subject_key=msub_")
    expect(logged).not.toMatch(/example\.com/i)
  })
  it("is idempotent: an already suppressed address counts as already", async () => {
    const ops = { suppress: jest.fn(async () => ({ created: false })) }
    const { res } = await call(events, { ops })
    expect(res.body).toEqual({
      suppressed: 0,
      already: 2,
      invalid: 0,
      unknown_store: 0,
      ignored: 1,
    })
  })
  it("counts an invalid address and answers 400 for a bad payload", async () => {
    const bad = {
      events: [
        { type: "complaint", store_id: "st_1", address: "not-an-address" },
      ],
    }
    const a = await call(bad)
    expect(a.res.body).toMatchObject({ suppressed: 0, invalid: 1 })
    const b = await call({ events: [] })
    expect(b.res.statusCode).toBe(400)
  })
  it("answers 500 when the write fails so the provider retries", async () => {
    const ops = {
      suppress: jest.fn(async () => {
        throw new Error("db")
      }),
    }
    const { res } = await call(events, { ops })
    expect(res.statusCode).toBe(500)
  })
  it("answers 503 when no subject hash key may be used", async () => {
    process.env.AC_ENVIRONMENT = "production"
    const old = process.env.NODE_ENV
    const { res } = await call(events)
    process.env.NODE_ENV = old
    expect(res.statusCode).toBe(503)
  })

  it("B132-08 L1: a replay of an answered delivery is not processed again", async () => {
    const first = await call(events)
    expect(first.res.statusCode).toBe(200)
    const again = await call(events, { header: first.header })
    expect(again.res.statusCode).toBe(200)
    expect(again.res.body).toEqual({ replay: true })
    expect(again.ops.suppress).not.toHaveBeenCalled()
    expect(logger.warn.mock.calls.flat().join("\n")).toContain("replay_ignored")
  })
  it("B132-08 L1: a failed (500) delivery can be retried with the same header", async () => {
    const failing = {
      suppress: jest.fn(async () => {
        throw new Error("db")
      }),
    }
    const first = await call(events, { ops: failing })
    expect(first.res.statusCode).toBe(500)
    const retry = await call(events, { header: first.header })
    expect(retry.res.statusCode).toBe(200)
    expect(retry.ops.suppress).toHaveBeenCalledTimes(2)
  })
  it("B132-08 L2: events for unknown stores are counted, not written", async () => {
    const stores = {
      getStore: jest.fn(async (id: string) => {
        if (id === "st_1") return { id }
        throw new StoreLaunchError("store_not_found", 404, "store not found")
      }),
    }
    const body = {
      events: [
        { type: "complaint", store_id: "st_1", address: "a@example.com" },
        { type: "complaint", store_id: "st_ghost", address: "b@example.com" },
        { type: "complaint", store_id: "st_ghost", address: "c@example.com" },
      ],
    }
    const { res, ops } = await call(body, { stores })
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({
      suppressed: 1,
      already: 0,
      invalid: 0,
      unknown_store: 2,
      ignored: 0,
    })
    expect(ops.suppress).toHaveBeenCalledTimes(1)
    expect(ops.suppress.mock.calls[0][0]).toBe("st_1")
    // One lookup per store id per delivery.
    expect(stores.getStore).toHaveBeenCalledTimes(2)
    const warned = logger.warn.mock.calls.flat().join("\n")
    expect(warned).toContain("unknown_store")
    expect(warned).not.toMatch(/example\.com/i)
  })
  it("B132-08 L2: a store lookup failure answers 500 and a missing store module 503", async () => {
    const broken = {
      getStore: jest.fn(async () => {
        throw new Error("db down")
      }),
    }
    const a = await call(events, { stores: broken })
    expect(a.res.statusCode).toBe(500)
    expect(a.ops.suppress).not.toHaveBeenCalled()
    const b = await call(events, { stores: null })
    expect(b.res.statusCode).toBe(503)
    expect(b.ops.suppress).not.toHaveBeenCalled()
  })
  it("B132-08 L3: the route has a per-IP rate limit middleware", () => {
    expect(typeof emailEventsRateLimit).toBe("function")
    const middlewares = jest.requireActual("../../../middlewares").default
    const route = middlewares.routes.find(
      (r: { matcher: string }) => r.matcher === "/hooks/email-events"
    )
    expect(route.middlewares).toContain(emailEventsRateLimit)
  })
})
