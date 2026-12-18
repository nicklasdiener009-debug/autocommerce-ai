import { POST } from "../route"
import { signEmailEvents } from "../../../../lib/email/bounce-events"
import { MARKETING_OPS_MODULE } from "../../../../modules/marketing-ops"

const SECRET = "s".repeat(40)
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }

function call(
  body: unknown,
  opts: { sign?: boolean; header?: string; ops?: any } = {}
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
  const req: any = {
    body,
    rawBody: Buffer.from(raw),
    headers: { "x-ac-signature": header },
    scope: {
      resolve: (k: string) => (k === MARKETING_OPS_MODULE ? ops : logger),
    },
  }
  return POST(req, res).then(() => ({ res, ops }))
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
})
