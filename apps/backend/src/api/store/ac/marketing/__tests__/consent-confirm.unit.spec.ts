import { POST } from "../consent/confirm/route"
import { confirmFlow } from "../../../../../workflows/marketing-ops/flows"
import { MarketingOpsError } from "../../../../../modules/marketing-ops/errors"
import { closeRateLimitRedis } from "../../../../../lib/rate-limit/redis"

/**
 * SEC-0915-21: the storefront confirmation link is the only confirm path.
 * The flow is faked; the module's own guard is covered by the storage spec.
 */
jest.mock("../../../../../workflows/marketing-ops/flows", () => ({
  confirmFlow: jest.fn(),
}))

const SUBJECT = `msub_${"a".repeat(64)}`
const TOKEN = "t".repeat(32)
const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() }

function call(
  body: unknown,
  channels: string[] | null = ["sc_A"],
  ip = "203.0.113.9"
) {
  const res: any = {
    statusCode: 0,
    body: undefined,
    headers: {} as Record<string, string>,
  }
  res.status = (c: number) => ((res.statusCode = c), res)
  res.json = (b: unknown) => ((res.body = b), res)
  res.setHeader = (k: string, v: string) => ((res.headers[k] = v), res)
  const req: any = {
    body,
    scope: { resolve: () => logger },
    headers: {},
    ip,
    socket: { remoteAddress: ip },
    get: () => undefined,
  }
  if (channels) req.publishable_key_context = { sales_channel_ids: channels }
  return POST(req, res).then(() => res)
}

describe("POST /store/ac/marketing/consent/confirm", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    delete process.env.REDIS_URL
    process.env.CONSENT_CONFIRM_RATE_LIMIT = "1000"
  })
  afterAll(async () => {
    delete process.env.CONSENT_CONFIRM_RATE_LIMIT
    await closeRateLimitRedis()
  })

  it("confirms through the flow as the customer link, answering the status only", async () => {
    ;(confirmFlow as jest.Mock).mockResolvedValue({
      status: "confirmed",
      written: true,
    })
    const res = await call({
      store_id: "sc_A",
      subject_key: SUBJECT,
      token: TOKEN,
    })
    expect([res.statusCode, res.body]).toEqual([200, { status: "confirmed" }])
    expect(confirmFlow).toHaveBeenCalledWith(expect.anything(), "sc_A", {
      subject_key: SUBJECT,
      token: TOKEN,
    })
  })

  it("answers one generic 400 for a bad body, a foreign store, no key context and a rule error", async () => {
    ;(confirmFlow as jest.Mock).mockRejectedValue(
      new MarketingOpsError("invalid_token", 400, "x")
    )
    const cases = [
      await call({ store_id: "sc_A", subject_key: "nope", token: TOKEN }),
      await call({ store_id: "sc_B", subject_key: SUBJECT, token: TOKEN }),
      await call(
        { store_id: "sc_A", subject_key: SUBJECT, token: TOKEN },
        null
      ),
      await call({ store_id: "sc_A", subject_key: SUBJECT, token: TOKEN }),
    ]
    for (const r of cases)
      expect([r.statusCode, r.body.code]).toEqual([400, "confirmation_failed"])
    expect(confirmFlow).toHaveBeenCalledTimes(1)
  })

  it("keeps other domain statuses and rethrows unknown errors", async () => {
    ;(confirmFlow as jest.Mock).mockRejectedValueOnce(
      new MarketingOpsError("hash_key_missing", 503, "no key")
    )
    const r = await call({
      store_id: "sc_A",
      subject_key: SUBJECT,
      token: TOKEN,
    })
    expect([r.statusCode, r.body.code]).toEqual([503, "hash_key_missing"])
    ;(confirmFlow as jest.Mock).mockRejectedValueOnce(new Error("db down"))
    await expect(
      call({ store_id: "sc_A", subject_key: SUBJECT, token: TOKEN })
    ).rejects.toThrow("db down")
  })

  it("limits failed attempts per client IP with 429", async () => {
    process.env.CONSENT_CONFIRM_RATE_LIMIT = "2"
    const bad = { store_id: "sc_B", subject_key: SUBJECT, token: TOKEN }
    const ip = "198.51.100.77"
    expect((await call(bad, ["sc_A"], ip)).statusCode).toBe(400)
    expect((await call(bad, ["sc_A"], ip)).statusCode).toBe(400)
    const r = await call(bad, ["sc_A"], ip)
    expect(r.statusCode).toBe(429)
    expect(Number(r.headers["Retry-After"])).toBeGreaterThan(0)
  })

  it("two concurrent failures past the limit: the later one is counted and gets 429", async () => {
    process.env.CONSENT_CONFIRM_RATE_LIMIT = "1"
    ;(confirmFlow as jest.Mock).mockRejectedValue(
      new MarketingOpsError("invalid_token", 400, "x")
    )
    const bad = { store_id: "sc_A", subject_key: SUBJECT, token: TOKEN }
    const ip = "198.51.100.99"
    // Both pass the pre-check before either failure is counted.
    const codes = (
      await Promise.all([call(bad, ["sc_A"], ip), call(bad, ["sc_A"], ip)])
    ).map((r) => r.statusCode)
    expect(codes.sort()).toEqual([400, 429])
  })

  it("L-1: a client over the limit gets 429 without the token being evaluated", async () => {
    process.env.CONSENT_CONFIRM_RATE_LIMIT = "2"
    ;(confirmFlow as jest.Mock).mockResolvedValue({
      status: "confirmed",
      written: true,
    })
    const bad = { store_id: "sc_B", subject_key: SUBJECT, token: TOKEN }
    const good = { store_id: "sc_A", subject_key: SUBJECT, token: TOKEN }
    const ip = "198.51.100.88"
    await call(bad, ["sc_A"], ip)
    await call(bad, ["sc_A"], ip)
    ;(confirmFlow as jest.Mock).mockClear()
    const r = await call(good, ["sc_A"], ip)
    expect(r.statusCode).toBe(429)
    expect(confirmFlow).not.toHaveBeenCalled()
    // another client is unaffected
    expect((await call(good, ["sc_A"], "198.51.100.89")).statusCode).toBe(200)
  })
})
