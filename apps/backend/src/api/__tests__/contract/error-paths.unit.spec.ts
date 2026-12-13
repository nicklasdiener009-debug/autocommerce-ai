import { closeRateLimitRedis } from "../../../lib/rate-limit/redis"
import { sendRateLimited } from "../../../lib/rate-limit"
import { GET as feedGet } from "../../store/ac/feed/route"
import { POST as contactPost } from "../../store/ac/support/contact/route"
import { sendError } from "../../admin/ac/finance/shared"
import { parse } from "../../admin/ac/lifecycle/shared"
import { z } from "@medusajs/framework/zod"
import { errorShapeProblems } from "./error-shape"

/**
 * B147-05(b): error-path shapes of public store routes (and the shared
 * helpers every route uses): same {code, message} body, expected status,
 * no stack, path or internal ids.
 */
const mkRes = () => {
  const res: any = { statusCode: 200, headers: {} as Record<string, string> }
  res.status = (c: number) => ((res.statusCode = c), res)
  res.json = (b: unknown) => ((res.body = b), res)
  res.set = res.setHeader = (k: string, v: string) => (
    (res.headers[k] = v),
    res
  )
  return res
}
const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() }
const baseReq = (over: Record<string, unknown> = {}) =>
  ({
    body: {},
    query: {},
    headers: {},
    ip: "203.0.113.7",
    socket: { remoteAddress: "203.0.113.7" },
    get: () => undefined,
    publishable_key_context: { sales_channel_ids: ["sc_1"] },
    scope: { resolve: () => logger },
    ...over,
  }) as any

const cases: Array<[string, () => Promise<any>, number, string]> = []
const add = (
  name: string,
  run: () => Promise<any>,
  status: number,
  code: string
) => cases.push([name, run, status, code])

// feed
const feedReq = (over: Record<string, unknown>) => baseReq(over)
add(
  "feed: key without exactly one store",
  async () => {
    const res = mkRes()
    await feedGet(
      feedReq({ publishable_key_context: { sales_channel_ids: [] } }),
      res
    )
    return res
  },
  400,
  "store_scope_required"
)
add(
  "feed: key with two stores",
  async () => {
    const res = mkRes()
    await feedGet(
      feedReq({ publishable_key_context: { sales_channel_ids: ["a", "b"] } }),
      res
    )
    return res
  },
  400,
  "store_scope_required"
)
const feedWith = (store: unknown) => async () => {
  const res = mkRes()
  await feedGet(
    feedReq({
      scope: { resolve: () => ({ findStoreByChannel: async () => store }) },
    }),
    res
  )
  return res
}
add("feed: unknown store", feedWith(null), 404, "store_not_found")
add(
  "feed: publication off",
  feedWith({ id: "s", publication_enabled: false }),
  403,
  "feed_disabled"
)

// support contact (each call from its own client IP, the limiter is per IP)
let n = 10
const contact =
  (body: unknown, over: Record<string, unknown> = {}) =>
  async () => {
    const res = mkRes()
    const ip = `203.0.113.${++n}`
    await contactPost(
      baseReq({ body, ip, socket: { remoteAddress: ip }, ...over }),
      res
    )
    return res
  }
add(
  "contact: no store scope",
  contact({}, { publishable_key_context: { sales_channel_ids: [] } }),
  400,
  "store_scope_required"
)
for (const [n, body] of Object.entries({
  "empty body": {},
  "missing email": { message: "hello there" },
  "bad email": { email: "nope", message: "hello there" },
  "huge message": { email: "a@example.invalid", message: "x".repeat(100_000) },
  "unknown key": {
    email: "a@example.invalid",
    message: "hi there",
    admin: true,
  },
  "array body": [],
  "null body": null,
  "email only": { email: "a@example.invalid" },
  "string body": "hello",
  numbers: { email: 1, message: 2 },
}))
  add(`contact: ${n}`, contact(body), 400, "invalid_request")

// shared helpers every route uses
add(
  "rate limit helper",
  async () => {
    const res = mkRes()
    sendRateLimited(res, 30)
    return res
  },
  429,
  "rate_limited"
)
add(
  "finance domain error (404)",
  async () => {
    const res = mkRes()
    sendError(res, { code: "not_found", status: 404, message: "nothing here" })
    return res
  },
  404,
  "not_found"
)
add(
  "finance domain error (409)",
  async () => {
    const res = mkRes()
    sendError(res, { code: "already_done", status: 409, message: "done" })
    return res
  },
  409,
  "already_done"
)
add(
  "finance domain error (403)",
  async () => {
    const res = mkRes()
    sendError(res, { code: "forbidden", status: 403, message: "not allowed" })
    return res
  },
  403,
  "forbidden"
)
add(
  "admin query parse failure",
  async () => {
    const res = mkRes()
    parse(z.strictObject({ a: z.string() }), { a: 1, b: 2 }, res)
    return res
  },
  400,
  "invalid_request"
)

describe("error paths keep one shape (B147-05b)", () => {
  afterAll(async () => closeRateLimitRedis())
  it("covers at least 20 representative error paths", () => {
    expect(cases.length).toBeGreaterThanOrEqual(20)
  })
  it.each(cases)("%s", async (_n, run, status, code) => {
    const res = await run()
    expect(res.statusCode).toBe(status)
    expect(res.body.code).toBe(code)
    expect(errorShapeProblems(res.body)).toEqual([])
  })
  it("the checker itself rejects leaks", () => {
    expect(
      errorShapeProblems({ code: "x_y", message: "at /home/u/a.ts:1" }).length
    ).toBeGreaterThan(0)
    expect(
      errorShapeProblems({ code: "x_y", message: "cart_01HZZZZZZZZZZZZZZZZZ" })
        .length
    ).toBeGreaterThan(0)
    expect(
      errorShapeProblems({ code: "Bad", message: "m", stack: "s" }).length
    ).toBeGreaterThan(1)
  })
})
