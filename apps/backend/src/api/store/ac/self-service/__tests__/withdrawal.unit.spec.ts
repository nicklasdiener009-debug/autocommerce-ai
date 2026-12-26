import { Modules } from "@medusajs/framework/utils"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SELF_SERVICE_PATHS } from "../shared"
import { POST as withdraw } from "../withdrawal-request/route"
import { ORDER_ACCESS_MODULE } from "../../../../../modules/order-access"
import { ORDER_OPS_MODULE } from "../../../../../modules/order-ops"
import { POST_PURCHASE_MODULE } from "../../../../../modules/post-purchase"
import { SUPPORT_MODULE } from "../../../../../modules/support"
import { EXCEPTION_PORT_KEY } from "../../../../../lib/ops/exception-port"

/**
 * B162-04a withdrawal-request route (§ 356a BGB, Art. 11a CRD); harness
 * copied from routes.unit.spec.ts. The self-service store routes with every service replaced by a fake
 * (R-032 coverage for src/api/store/ac). The HTTP spec
 * integration-tests/http/self-service.spec.ts runs them for real. All data
 * is synthetic.
 */

const mocks = {
  createReturn: jest.fn(),
  read: jest.fn(),
  handleContact: jest.fn(),
  signupFlow: jest.fn(),
  emailHash: jest.fn(),
  ack: jest.fn(),
}
jest.mock("../../../../../modules/notifications/customer-container", () => ({
  sendWithdrawalAck: (...a: unknown[]) => mocks.ack(...a),
}))

jest.mock("../../../../../workflows/post-purchase/flows", () => ({
  createReturn: (...a: unknown[]) => mocks.createReturn(...a),
}))
jest.mock("../../../../../workflows/post-purchase/sources", () => ({
  resolveOrderPayments: () => ({ read: (id: string) => mocks.read(id) }),
}))
jest.mock("../../../../../lib/support-intake/intake", () => ({
  handleContact: (...a: unknown[]) => mocks.handleContact(...a),
}))
jest.mock("../../../../../workflows/marketing-ops/flows", () => ({
  signupFlow: (...a: unknown[]) => mocks.signupFlow(...a),
}))
jest.mock("../../../../../lib/support-intake/email", () => {
  const actual = jest.requireActual("../../../../../lib/support-intake/email")
  return {
    ...actual,
    emailHash: (...a: unknown[]) => mocks.emailHash(...a),
  }
})

type Order = {
  id: string
  email: string
  sales_channel_id: string
  display_id: number
}
let orders: Order[]
let returns: {
  status: string
  lines: { order_line_id: string; quantity: number }[]
}[]
let cases: unknown[]
let opsStatus: string | null
let opened: any[]
let portFails: boolean | string = false
let transitions: unknown[]
let logger: Record<string, jest.Mock>
let ipSeq = 0
let orderItems: Record<string, unknown>[]
let itemsThrow = false
/** A per-key mutex like Medusa's locking module (unit fake). */
let held: Map<string, Promise<void>>
let lockCalls: { key: string; args: any }[]
let lockFault: ((phase: "before" | "after") => void) | undefined
const fakeLocking = {
  execute: async (
    key: string,
    fn: () => Promise<unknown>,
    args?: { timeout?: number; expire?: number }
  ) => {
    lockCalls.push({ key, args })
    lockFault?.("before")
    while (held.has(key)) await held.get(key)
    let release!: () => void
    held.set(key, new Promise<void>((r) => (release = r)))
    try {
      const out = await fn()
      lockFault?.("after")
      return out
    } finally {
      held.delete(key)
      release()
    }
  },
}

const scope = () => {
  const registry: Record<string, unknown> = {
    [ContainerRegistrationKeys.LOGGER]: logger,
    [ContainerRegistrationKeys.QUERY]: {
      graph: async (cfg: any) => {
        if (cfg.entity === "order_cart" && cfg.filters.order_id)
          return { data: [{ cart_id: "cart_1" }] }
        if (cfg.entity === "order" && cfg.fields.includes("items.id")) {
          if (itemsThrow) throw new Error("order read failed")
          return {
            data: orders
              .filter(
                (o) =>
                  o.id === cfg.filters.id &&
                  o.sales_channel_id === cfg.filters.sales_channel_id
              )
              .map((o) => ({ ...o, items: orderItems })),
          }
        }
        if (cfg.entity === "order_cart")
          return {
            data:
              cfg.filters.cart_id === "cart_1" ? [{ order_id: "order_1" }] : [],
          }
        if (cfg.filters.id)
          return { data: orders.filter((o) => o.id === cfg.filters.id) }
        return {
          data: orders.filter(
            (o) =>
              o.sales_channel_id === cfg.filters.sales_channel_id &&
              o.display_id === cfg.filters.display_id
          ),
        }
      },
    },
    [ORDER_ACCESS_MODULE]: {
      resolveAccess: async (ref: string, token: string) =>
        ref === "REF_GOOD" && token === "tok" ? "cart_1" : null,
    },
    [SUPPORT_MODULE]: {
      createCase: async (...a: unknown[]) => (cases.push(a), { id: "scase_1" }),
    },
    [EXCEPTION_PORT_KEY]: {
      open: async (i: unknown) => {
        if (typeof portFails === "string") throw portFails
        if (portFails) throw new Error("port down")
        opened.push(i)
        return { id: "exc_1", created: true }
      },
    },
    [Modules.LOCKING]: fakeLocking,
    [POST_PURCHASE_MODULE]: {
      listReturns: async () => returns,
    },
    [ORDER_OPS_MODULE]: {
      get: async () => {
        if (opsStatus === null)
          throw Object.assign(new Error("nf"), { code: "not_found" })
        return { status: opsStatus }
      },
      ensure: async () => (
        (opsStatus = "received"),
        { order_ops: { status: "received" } }
      ),
      transition: async (i: any) => (
        transitions.push(i),
        { status: "cancellation_requested" }
      ),
    },
  }
  return { resolve: (k: string) => registry[k] }
}

function req(body: unknown, channels: unknown = ["sc_a"], ip?: string) {
  return {
    body,
    headers: {},
    socket: { remoteAddress: ip ?? `203.0.113.${(++ipSeq % 250) + 1}` },
    publishable_key_context: { sales_channel_ids: channels },
    scope: scope(),
  } as any
}

function res() {
  const r: any = { headers: {} as Record<string, string> }
  r.setHeader = (k: string, v: string) => (r.headers[k] = v)
  r.set = r.setHeader
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}

type Handler = (req: any, res: any) => Promise<void>
const send = async (
  h: Handler,
  body: unknown,
  channels?: unknown,
  ip?: string
) => {
  const r = res()
  await h(req(body, channels, ip), r)
  return r
}

const proof = (over: Record<string, unknown> = {}) => ({
  display_id: 7,
  email: "Guest@Example.test",
  ...over,
})
const logs = () =>
  Object.values(logger)
    .flatMap((m) => m.mock.calls.flat())
    .join("\n")

const ORDER: Order = {
  id: "order_1",
  email: "guest@example.test",
  sales_channel_id: "sc_a",
  display_id: 7,
}
const TOKEN = { order_ref: "REF_GOOD", token: "tok" }

const saved = { ...process.env }
beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset()
  mocks.emailHash.mockReturnValue("a".repeat(64))
  orders = [ORDER]
  returns = []
  orderItems = []
  held = new Map()
  lockCalls = []
  lockFault = undefined
  cases = []
  opsStatus = "routed"
  transitions = []
  opened = []
  portFails = false
  logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  delete process.env.REDIS_URL
  process.env.SELF_SERVICE_IP_RATE_LIMIT = "1000"
  process.env.SELF_SERVICE_ORDER_RATE_LIMIT = "1000"
  process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "1000"
  process.env.SELF_SERVICE_PROOF_EMAIL_RATE_LIMIT = "1000"
  process.env.SELF_SERVICE_STORE_PROOF_RATE_LIMIT = "1000"
  process.env.SELF_SERVICE_SIGNUP_COOLDOWN_SECONDS = "86400"
  process.env.SELF_SERVICE_PRIVACY_COOLDOWN_SECONDS = "604800"
  process.env.RATE_LIMIT_PREFIX = `ss-unit-${++ipSeq}`
  process.env.MARKETING_CONSENT_HASH_KEY =
    "unit-spec-consent-hmac-value-long-enough"
})
afterAll(() => {
  process.env = saved
})

const ITEMS = [
  { id: "ordli_1", title: "Mug", variant_title: "Blue", quantity: 2 },
  { id: "ordli_2", title: "Plate", variant_title: null, quantity: 1 },
]
const created = {
  created: true,
  return_request: { id: "pprtn_1", status: "under_review" },
}

describe("POST withdrawal-request", () => {
  beforeEach(() => {
    orderItems = ITEMS
    itemsThrow = false
    mocks.ack.mockResolvedValue("sent")
  })

  it("is a self-service path (body limit, CORS, rate limits)", () => {
    expect(SELF_SERVICE_PATHS).toContain(
      "/store/ac/self-service/withdrawal-request"
    )
  })

  it("needs a key with exactly one store first", async () => {
    const r = await send(withdraw, { order: proof(), name: "A" }, [])
    expect([r.code, r.body.code]).toEqual([400, "store_scope_required"])
    expect(mocks.ack).not.toHaveBeenCalled()
  })

  it("receives the statement, opens a return without a reason and acknowledges with content and time", async () => {
    mocks.createReturn.mockResolvedValue(created)
    const before = Date.now()
    const r = await send(withdraw, {
      order: proof(),
      name: "Test Person",
      language: "de",
    })
    expect(r.code).toBe(202)
    expect(r.body).toMatchObject({
      status: "received",
      return_request_id: "pprtn_1",
      acknowledgement: "sent",
    })
    expect(Date.parse(r.body.received_at)).toBeGreaterThanOrEqual(before)
    const input = mocks.createReturn.mock.calls[0][1]
    expect(input.reason_code).toBe("changed_mind")
    expect(input.lines).toEqual([
      { order_line_id: "ordli_1", quantity: 2 },
      { order_line_id: "ordli_2", quantity: 1 },
    ])
    expect(lockCalls.length).toBeGreaterThan(0)
    const ack = mocks.ack.mock.calls[0][1]
    expect(ack).toMatchObject({
      order_id: "order_1",
      display_id: 7,
      address: "Guest@Example.test",
      locale: "de-DE",
      name: "Test Person",
      received_at: r.body.received_at,
      items: ["2 x Mug (Blue)", "1 x Plate"],
    })
  })

  it("withdraws only the chosen lines", async () => {
    mocks.createReturn.mockResolvedValue(created)
    const r = await send(withdraw, {
      order: proof(),
      name: "A",
      lines: [{ order_line_id: "ordli_2", quantity: 1 }],
    })
    expect(r.code).toBe(202)
    expect(mocks.ack.mock.calls[0][1].items).toEqual(["1 x Plate"])
    expect(mocks.ack.mock.calls[0][1].locale).toBe("nl-NL")
  })

  it("still receives and acknowledges the statement when a return is already open", async () => {
    returns = [
      {
        status: "under_review",
        lines: [
          { order_line_id: "ordli_1", quantity: 2 },
          { order_line_id: "ordli_2", quantity: 1 },
        ],
      },
    ]
    const r = await send(withdraw, { order: proof(), name: "A" })
    expect(r.code).toBe(202)
    expect(r.body.return_request_id).toBeNull()
    expect(mocks.createReturn).not.toHaveBeenCalled()
    expect(mocks.ack).toHaveBeenCalledTimes(1)
    expect(logs()).toMatch(/withdrawal\.received.*return_already_requested/)
  })

  it("still receives the statement when the return workflow fails", async () => {
    mocks.createReturn.mockRejectedValue(
      Object.assign(new Error("x"), {
        code: "return_not_possible",
        status: 409,
      })
    )
    const r = await send(withdraw, { order: proof(), name: "A" })
    expect(r.code).toBe(202)
    expect(mocks.ack).toHaveBeenCalledTimes(1)
    expect(logs()).toMatch(/return_not_possible/)
  })

  it("still receives and acknowledges the statement when the order items cannot be read", async () => {
    itemsThrow = true
    const r = await send(withdraw, { order: proof(), name: "A" })
    expect(r.code).toBe(202)
    expect(mocks.createReturn).not.toHaveBeenCalled()
    expect(mocks.ack).toHaveBeenCalledTimes(1)
    expect(mocks.ack.mock.calls[0][1]).toMatchObject({ items: [] })
  })

  it("reports a pending acknowledgement when the e-mail could not be sent", async () => {
    mocks.createReturn.mockResolvedValue(created)
    mocks.ack.mockResolvedValue("paused")
    const r = await send(withdraw, { order: proof(), name: "A" })
    expect(r.body.acknowledgement).toBe("pending")
  })

  it("answers the same 404 for an unknown order and sends nothing", async () => {
    const r = await send(withdraw, {
      order: proof({ email: "other@example.test" }),
      name: "A",
    })
    expect(r.code).toBe(404)
    expect(mocks.ack).not.toHaveBeenCalled()
    expect(mocks.createReturn).not.toHaveBeenCalled()
  })

  it("requires a name and refuses markup in it", async () => {
    for (const name of ["", "  ", "<b>x</b>", "a\nb"]) {
      const r = await send(withdraw, { order: proof(), name })
      expect(r.code).toBe(400)
    }
    expect(mocks.ack).not.toHaveBeenCalled()
  })

  describe("ops exception (B170-03)", () => {
    it("opens none when the return is opened and the ack is sent", async () => {
      mocks.createReturn.mockResolvedValue(created)
      await send(withdraw, { order: proof(), name: "A" })
      expect(opened).toEqual([])
    })

    it("opens none when a return is already open", async () => {
      returns = [
        {
          status: "under_review",
          lines: [
            { order_line_id: "ordli_1", quantity: 2 },
            { order_line_id: "ordli_2", quantity: 1 },
          ],
        },
      ]
      await send(withdraw, { order: proof(), name: "A" })
      expect(opened).toEqual([])
    })

    it("opens a high withdrawal exception when the workflow fails", async () => {
      mocks.createReturn.mockRejectedValue(
        Object.assign(new Error("x"), { code: "return_not_possible" })
      )
      const r = await send(withdraw, { order: proof(), name: "A" })
      expect(r.code).toBe(202)
      expect(opened).toHaveLength(1)
      expect(opened[0]).toMatchObject({
        kind: "withdrawal",
        severity: "high",
        order_id: "order_1",
        reason_code: "withdrawal_no_return_opened",
        evidence: { return_outcome: "return_not_possible" },
      })
      expect(JSON.stringify(opened[0])).not.toMatch(/example\.test|Test Person/)
    })

    it("opens one when the order is busy (lock fails) or no line is returnable", async () => {
      lockFault = () => {
        throw Object.assign(new Error("busy"), { code: "order_busy" })
      }
      await send(withdraw, { order: proof(), name: "A" })
      expect(opened[0]).toMatchObject({
        reason_code: "withdrawal_no_return_opened",
        evidence: { return_outcome: "order_busy" },
      })
    })

    it("opens one when the acknowledgement is paused", async () => {
      mocks.createReturn.mockResolvedValue(created)
      mocks.ack.mockResolvedValue("paused")
      const r = await send(withdraw, { order: proof(), name: "A" })
      expect(r.body.acknowledgement).toBe("pending")
      expect(opened).toHaveLength(1)
      expect(opened[0]).toMatchObject({
        kind: "withdrawal",
        severity: "high",
        reason_code: "withdrawal_ack_not_sent",
      })
    })

    it("never puts a free-form error code into the exception evidence", async () => {
      mocks.createReturn.mockRejectedValue(
        Object.assign(new Error("x"), { code: "Not Safe: buyer@example.test" })
      )
      await send(withdraw, { order: proof(), name: "A" })
      expect(opened[0]).toMatchObject({
        evidence: { return_outcome: "return_failed" },
      })
      expect(JSON.stringify(opened[0])).not.toContain("buyer@example.test")
    })

    it("logs a generic error name when the port throws a non-Error", async () => {
      mocks.createReturn.mockResolvedValue(created)
      mocks.ack.mockResolvedValue("failed")
      portFails = "string"
      const r = await send(withdraw, { order: proof(), name: "A" })
      expect(r.code).toBe(202)
      expect(JSON.stringify(logger.error.mock.calls)).toContain(
        "withdrawal.exception_failed"
      )
    })

    it("still answers 202 when the exception cannot be opened", async () => {
      mocks.createReturn.mockResolvedValue(created)
      mocks.ack.mockResolvedValue("failed")
      portFails = true
      const r = await send(withdraw, { order: proof(), name: "A" })
      expect(r.code).toBe(202)
      expect(logger.error).toHaveBeenCalled()
    })
  })
})
