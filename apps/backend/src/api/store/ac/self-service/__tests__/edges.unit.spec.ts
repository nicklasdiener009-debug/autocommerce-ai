import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { POST as signup } from "../../marketing/consent/signup/route"
import { readReturnState } from "../shared"
import { POST_PURCHASE_MODULE } from "../../../../../modules/post-purchase"
import { MarketingOpsError } from "../../../../../modules/marketing-ops/errors"
import { RECEIVED } from "../../../../../lib/self-service"

/**
 * Edge paths of the self-service shared steps and the newsletter sign-up
 * route that routes.unit.spec.ts does not reach: a pause during sign-up, a
 * lock that is not free, errors after the flow started, and odd order-line
 * shapes from the query layer. Fakes only, synthetic data.
 */

const mocks = { signupFlow: jest.fn() }
jest.mock("../../../../../workflows/marketing-ops/flows", () => ({
  signupFlow: (...a: unknown[]) => mocks.signupFlow(...a),
}))

let logger: Record<string, jest.Mock>
let lock: (key: string, fn: () => Promise<unknown>) => Promise<unknown>
let seq = 0
const saved = { ...process.env }

const scope = (extra: Record<string, unknown> = {}) => {
  const registry: Record<string, unknown> = {
    [ContainerRegistrationKeys.LOGGER]: logger,
    [Modules.LOCKING]: { execute: (k: string, fn: any) => lock(k, fn) },
    ...extra,
  }
  return { resolve: (k: string) => registry[k] }
}
const res = () => {
  const r: any = {}
  r.setHeader = r.set = () => r
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const send = async (email = "edge@example.test") => {
  const r = res()
  await signup(
    {
      body: { email },
      headers: {},
      socket: { remoteAddress: `203.0.113.${(++seq % 250) + 1}` },
      publishable_key_context: { sales_channel_ids: ["sc_a"] },
      scope: scope(),
    } as any,
    r
  )
  return r
}
const logs = () =>
  Object.values(logger)
    .flatMap((m) => m.mock.calls.flat())
    .join("\n")

beforeEach(() => {
  mocks.signupFlow.mockReset()
  logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  lock = (_k, fn) => fn()
  delete process.env.REDIS_URL
  process.env.SELF_SERVICE_IP_RATE_LIMIT = "1000"
  process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "1000"
  process.env.SELF_SERVICE_SIGNUP_COOLDOWN_SECONDS = "86400"
  process.env.RATE_LIMIT_PREFIX = `ss-edge-${++seq}`
  process.env.MARKETING_CONSENT_HASH_KEY =
    "unit-spec-consent-hmac-value-long-enough"
})
afterAll(() => {
  process.env = saved
})

describe("POST marketing/consent/signup edges", () => {
  it("a customer_messages pause answers 503 unavailable, not 'received', and does not use up the cooldown", async () => {
    mocks.signupFlow.mockRejectedValueOnce(
      new MarketingOpsError("paused", 503, "paused")
    )
    const r = await send()
    expect([r.code, r.body.code]).toEqual([503, "signup_unavailable"])
    expect(logs()).toContain("signup.paused")
    // after the pause is lifted the same address can sign up again
    mocks.signupFlow.mockResolvedValueOnce({ simulated: true })
    const again = await send()
    expect([again.code, again.body]).toEqual([202, RECEIVED])
    expect(mocks.signupFlow).toHaveBeenCalledTimes(2)
  })

  it("a lock that is not free means a request for the address is running: 202 received, nothing sent", async () => {
    lock = async () => {
      throw new Error("lock timeout")
    }
    const r = await send()
    expect([r.code, r.body]).toEqual([202, RECEIVED])
    expect(mocks.signupFlow).not.toHaveBeenCalled()
    expect(logs()).toContain("signup.cooldown")
  })

  it("any other error after the flow started is not hidden", async () => {
    mocks.signupFlow.mockRejectedValueOnce(new Error("db down"))
    await expect(send()).rejects.toThrow("db down")
  })

  it("a MarketingOpsError other than a pause is not hidden either", async () => {
    mocks.signupFlow.mockRejectedValueOnce(
      new MarketingOpsError("invalid_data", 400, "bad")
    )
    await expect(send()).rejects.toThrow("bad")
  })
})

describe("readReturnState order-line shapes", () => {
  const run = async (data: unknown) => {
    const s = scope({
      [ContainerRegistrationKeys.QUERY]: { graph: async () => ({ data }) },
      [POST_PURCHASE_MODULE]: { listReturns: async () => [] },
    })
    return readReturnState(s as any, "sc_a", "order_1")
  }
  it("reads Medusa BigNumber and plain quantities and keeps only positive finite ones", async () => {
    const { items, returns } = await run([
      {
        items: [
          {
            id: "i1",
            title: "A",
            variant_title: "Blue",
            quantity: { numeric: 2 },
          },
          { id: "i2", title: null, variant_title: 5, quantity: 3 },
          { id: "i3", title: "C", quantity: 0 },
          { id: "i4", title: "D", quantity: "x" },
          { id: "i5", title: "E", quantity: { numeric: -1 } },
          null,
        ],
      },
    ])
    expect(items).toEqual([
      { order_line_id: "i1", title: "A", variant_title: "Blue", quantity: 2 },
      { order_line_id: "i2", title: "", variant_title: null, quantity: 3 },
    ])
    expect(returns).toEqual([])
  })
  it("an unknown order or one without items has no returnable lines", async () => {
    expect((await run([])).items).toEqual([])
    expect((await run(undefined)).items).toEqual([])
    expect((await run([{ id: "order_1" }])).items).toEqual([])
  })
})
