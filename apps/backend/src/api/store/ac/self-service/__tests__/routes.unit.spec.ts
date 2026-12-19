import { Modules } from "@medusajs/framework/utils"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { POST as cancel } from "../cancel-request/route"
import { POST as returnRequest } from "../return-request/route"
import { POST as privacy, DEFAULT_PRIVACY_TEXT } from "../privacy-request/route"
import { POST as orderLines } from "../order-lines/route"
import { POST as signup } from "../../marketing/consent/signup/route"
import { SELF_SERVICE_PATHS } from "../shared"
import { ORDER_ACCESS_MODULE } from "../../../../../modules/order-access"
import { ORDER_OPS_MODULE } from "../../../../../modules/order-ops"
import { POST_PURCHASE_MODULE } from "../../../../../modules/post-purchase"
import { SUPPORT_MODULE } from "../../../../../modules/support"
import { NOT_FOUND, RECEIVED } from "../../../../../lib/self-service"

/**
 * The self-service store routes with every service replaced by a fake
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
}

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
let transitions: unknown[]
let logger: Record<string, jest.Mock>
let ipSeq = 0
let orderItems: Record<string, unknown>[]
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
        if (cfg.entity === "order" && cfg.fields.includes("items.id"))
          return {
            data: orders
              .filter(
                (o) =>
                  o.id === cfg.filters.id &&
                  o.sales_channel_id === cfg.filters.sales_channel_id
              )
              .map((o) => ({ ...o, items: orderItems })),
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

describe("shared steps", () => {
  it("lists the seven paths (B162-04a adds withdrawal-request)", () => {
    expect(SELF_SERVICE_PATHS).toHaveLength(7)
  })

  it("refuses over the per-IP limit before anything else", async () => {
    process.env.SELF_SERVICE_IP_RATE_LIMIT = "1"
    const ip = "198.18.1.1"
    expect((await send(cancel, {}, undefined, ip)).code).toBe(400)
    const r = await send(cancel, {}, undefined, ip)
    expect(r.code).toBe(429)
  })

  it("needs a key with exactly one store and a body", async () => {
    const r = await send(cancel, { order: proof() }, ["sc_a", "sc_b"])
    expect([r.code, r.body.code]).toEqual([400, "store_scope_required"])
    const none = await send(cancel, undefined)
    expect([none.code, none.body.code]).toEqual([400, "invalid_request"])
  })

  it("every route needs the key's single store first", async () => {
    for (const h of [cancel, returnRequest, orderLines, privacy, signup]) {
      const r = await send(h, {}, [])
      expect([r.code, r.body.code]).toEqual([400, "store_scope_required"])
    }
  })

  it("refuses over the per-order limit, before the proof is checked", async () => {
    process.env.SELF_SERVICE_ORDER_RATE_LIMIT = "1"
    const wrong = { order: proof({ email: "x@example.test" }) }
    expect((await send(cancel, wrong)).code).toBe(404)
    expect((await send(cancel, { order: proof() })).code).toBe(429)
    // A valid token for this order is not locked out (IR-W2-54 L4) ...
    expect((await send(cancel, { order: proof(TOKEN) })).code).toBe(202)
    // ... but a wrong token counts like no token.
    const bad = { order: proof({ order_ref: "REF_GOOD", token: "bad" }) }
    expect((await send(cancel, bad)).code).toBe(429)
  })

  it("a valid token of another order gives no exemption", async () => {
    process.env.SELF_SERVICE_ORDER_RATE_LIMIT = "1"
    orders = [ORDER, { ...ORDER, id: "order_2", display_id: 8 }]
    const other = (email: string) => ({
      order: { display_id: 8, email, ...TOKEN },
    })
    expect((await send(cancel, other("x@example.test"))).code).toBe(404)
    expect((await send(cancel, other("y@example.test"))).code).toBe(429)
  })

  it("counts proofs per address and per store, and logs an exhausted store budget", async () => {
    process.env.SELF_SERVICE_PROOF_EMAIL_RATE_LIMIT = "1"
    expect((await send(cancel, { order: proof() })).code).toBe(202)
    const again = await send(cancel, { order: proof({ display_id: 99 }) })
    expect(again.code).toBe(429)
    process.env.SELF_SERVICE_PROOF_EMAIL_RATE_LIMIT = "1000"
    process.env.SELF_SERVICE_STORE_PROOF_RATE_LIMIT = "1"
    process.env.RATE_LIMIT_PREFIX = `ss-unit-store-${++ipSeq}`
    expect((await send(cancel, { order: proof() })).code).toBe(202)
    expect((await send(cancel, { order: proof() })).code).toBe(429)
    expect(logs()).toContain("proof.store_budget_exhausted")
  })

  it("a token of another store's order does not skip this store's limits (IR-W2-87 Low-1)", async () => {
    process.env.SELF_SERVICE_STORE_PROOF_RATE_LIMIT = "1"
    process.env.RATE_LIMIT_PREFIX = `ss-unit-store-${++ipSeq}`
    try {
      orders = [{ ...ORDER, sales_channel_id: "sc_other" }]
      expect((await send(cancel, { order: proof(TOKEN) })).code).toBe(404)
      expect((await send(cancel, { order: proof(TOKEN) })).code).toBe(429)
    } finally {
      process.env.SELF_SERVICE_STORE_PROOF_RATE_LIMIT = "1000"
    }
  })

  it("a leaked token cannot guess the e-mail without a limit (IR-W2-87 Low-2)", async () => {
    // afterEach restores the environment.
    process.env.SELF_SERVICE_ORDER_RATE_LIMIT = "2"
    const guess = (i: number) => ({
      order: proof({ ...TOKEN, email: `guess${i}@example.test` }),
    })
    expect((await send(cancel, guess(1))).code).toBe(404)
    expect((await send(cancel, guess(2))).code).toBe(404)
    expect((await send(cancel, guess(3))).code).toBe(429)
  })

  it("a valid token is exempt from the address and store limits (SEC-0915-70/71)", async () => {
    process.env.SELF_SERVICE_PROOF_EMAIL_RATE_LIMIT = "1"
    process.env.SELF_SERVICE_STORE_PROOF_RATE_LIMIT = "1"
    process.env.RATE_LIMIT_PREFIX = `ss-unit-store-${++ipSeq}`
    try {
      const wrong = { order: proof({ display_id: 99 }) }
      expect((await send(cancel, wrong)).code).toBe(404)
      expect((await send(cancel, wrong)).code).toBe(429)
      expect((await send(cancel, { order: proof() })).code).toBe(429)
      expect((await send(cancel, { order: proof(TOKEN) })).code).toBe(202)
      const bad = { order: proof({ order_ref: "REF_GOOD", token: "bad" }) }
      expect((await send(cancel, bad)).code).toBe(429)
    } finally {
      process.env.SELF_SERVICE_PROOF_EMAIL_RATE_LIMIT = "1000"
      process.env.SELF_SERVICE_STORE_PROOF_RATE_LIMIT = "1000"
    }
  })
})

describe("POST cancel-request", () => {
  it("e-mail proof: a support case, fulfilment is not parked", async () => {
    const r = await send(cancel, { order: proof(), reason: "changed_mind" })
    expect([r.code, r.body]).toEqual([202, RECEIVED])
    expect(transitions).toEqual([])
    expect(cases).toHaveLength(1)
    const [store, input, actor] = cases[0] as any[]
    expect(store).toBe("sc_a")
    expect(input).toMatchObject({ language: "en", channel: "other" })
    expect(input.body).toContain("order_1")
    expect(input.body).toContain("changed_mind")
    expect(actor).toEqual({ type: "system", id: "customer_self_service" })
    expect(logs()).toContain("outcome=support_case")
    expect(logs().toLowerCase()).not.toContain("guest@example.test")
  })

  it("token proof: records cancellation_requested", async () => {
    const r = await send(cancel, {
      order: proof(TOKEN),
      reason: "changed_mind",
      language: "de",
    })
    expect([r.code, r.body]).toEqual([
      202,
      { status: "cancellation_requested" },
    ])
    expect(transitions).toEqual([
      expect.objectContaining({
        expected_from: "routed",
        path: ["cancellation_requested"],
        reason_code: "customer_cancel:order_token:changed_mind",
      }),
    ])
    expect(cases).toEqual([])
  })

  it("answers one 404 for unknown, wrong e-mail, wrong token and other store", async () => {
    const bodies = [
      proof({ display_id: 8 }),
      proof({ email: "other@example.test" }),
      proof({ order_ref: "REF_GOOD", token: "bad" }),
    ]
    for (const p of bodies) {
      const r = await send(cancel, { order: p })
      expect([r.code, r.body]).toEqual([404, NOT_FOUND])
    }
    const b = await send(cancel, { order: proof(TOKEN) }, ["sc_b"])
    expect([b.code, b.body]).toEqual([404, NOT_FOUND])
    expect(transitions).toEqual([])
    expect(cases).toEqual([])
  })

  it("creates the missing order_ops record first", async () => {
    opsStatus = null
    const r = await send(cancel, { order: proof(TOKEN) })
    expect(r.code).toBe(202)
    expect(transitions).toEqual([
      expect.objectContaining({ expected_from: "received" }),
    ])
  })

  it("refuses with 409 not_cancellable", async () => {
    opsStatus = "fulfilled"
    const r = await send(cancel, { order: proof(TOKEN) })
    expect([r.code, r.body.code]).toEqual([409, "not_cancellable"])
  })
})

describe("POST return-request", () => {
  const created = {
    created: true,
    return_request: { id: "pprtn_1", status: "under_review" },
  }
  const ordered = {
    lines: [
      { id: "ordli_1", title: "Mug", variant_title: "Blue", quantity: 2 },
      { id: "ordli_0", title: "Gone", variant_title: null, quantity: 0 },
    ],
  }

  it("requests every unit still returnable when no lines are given", async () => {
    orderItems = ordered.lines
    returns = [
      {
        status: "under_review",
        lines: [{ order_line_id: "ordli_1", quantity: 1 }],
      },
      {
        status: "rejected",
        lines: [{ order_line_id: "ordli_1", quantity: 1 }],
      },
    ]
    mocks.createReturn.mockResolvedValue(created)
    const r = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
    })
    expect([r.code, r.body]).toEqual([
      202,
      { status: "under_review", return_request_id: "pprtn_1" },
    ])
    const input = mocks.createReturn.mock.calls[0][1]
    expect(input).toMatchObject({
      store_id: "sc_a",
      order_id: "order_1",
      lines: [{ order_line_id: "ordli_1", quantity: 1 }],
      actor: { type: "system", id: "customer_self_service:order_email" },
    })
    expect(input.idempotency_key).toMatch(/^selfsvc:[0-9a-f]{40}$/)
  })

  it("refuses units that already have a return request", async () => {
    orderItems = ordered.lines
    returns = [
      { status: "closed", lines: [{ order_line_id: "ordli_1", quantity: 2 }] },
    ]
    const all = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
    })
    expect([all.code, all.body.code]).toEqual([409, "return_already_requested"])
    const one = await send(returnRequest, {
      order: proof(),
      reason_code: "other",
      lines: [{ order_line_id: "ordli_1", quantity: 1 }],
    })
    expect([one.code, one.body.code]).toEqual([409, "return_already_requested"])
    const foreign = await send(returnRequest, {
      order: proof(),
      reason_code: "other",
      lines: [{ order_line_id: "ordli_x", quantity: 1 }],
    })
    expect([foreign.code, foreign.body.code]).toEqual([
      409,
      "line_not_in_order",
    ])
    expect(mocks.createReturn).not.toHaveBeenCalled()
  })

  it("maps the workflow's refusals to documented codes", async () => {
    orderItems = ordered.lines
    const fail = (code: string, status: number) =>
      Object.assign(new Error(code), { code, status })
    const lines = [{ order_line_id: "ordli_1", quantity: 9 }]
    const cases_: [unknown, number, unknown][] = [
      [fail("quantity_exceeds_order", 409), 409, "quantity_exceeds_order"],
      [fail("order_not_found", 404), 404, "not_found"],
      [fail("idempotency_conflict", 409), 409, "return_not_possible"],
    ]
    for (const [err, code, body] of cases_) {
      mocks.createReturn.mockRejectedValueOnce(err)
      const r = await send(returnRequest, {
        order: proof(),
        reason_code: "damaged",
        lines,
      })
      expect([r.code, r.body.code]).toEqual([code, body])
    }
    mocks.createReturn.mockRejectedValueOnce(fail("db", 500))
    await expect(
      returnRequest(
        req({ order: proof(), reason_code: "damaged", lines }),
        res()
      )
    ).rejects.toThrow("db")
    mocks.createReturn.mockRejectedValueOnce(null)
    await expect(
      returnRequest(
        req({ order: proof(), reason_code: "damaged", lines }),
        res()
      )
    ).rejects.toBeNull()
  })

  it("answers 404 when the order has no lines, and stops at a failed proof", async () => {
    orderItems = []
    const r = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
    })
    expect([r.code, r.body]).toEqual([404, NOT_FOUND])
    orders = []
    expect(
      (await send(returnRequest, { order: proof(), reason_code: "damaged" }))
        .code
    ).toBe(404)
    expect((await send(returnRequest, { order: proof() })).code).toBe(400)
    const dup = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
      lines: [
        { order_line_id: "l", quantity: 1 },
        { order_line_id: "l", quantity: 1 },
      ],
    })
    expect(dup.code).toBe(400)
    expect(mocks.createReturn).not.toHaveBeenCalled()
  })

  it("takes the order money lock and its cart key with an explicit lease", async () => {
    orderItems = ordered.lines
    mocks.createReturn.mockResolvedValue(created)
    await send(returnRequest, { order: proof(), reason_code: "damaged" })
    expect(lockCalls.map((c) => c.key)).toEqual([
      "ac:order-money:order_1",
      "cart_1",
    ])
    for (const c of lockCalls)
      expect(c.args).toEqual({ timeout: 20, expire: 60 })
  })

  it("two parallel submits for the same units: one 202, one 409 (IR-W2-70)", async () => {
    orderItems = ordered.lines
    mocks.createReturn.mockImplementation(async (_s: unknown, i: any) => {
      // The insert takes a moment; a twin outside the lock would read the
      // open quantity in between.
      await new Promise((r) => setTimeout(r, 20))
      returns.push({ status: "under_review", lines: i.lines })
      return created
    })
    const body = { order: proof(), reason_code: "damaged" }
    const [a, b] = await Promise.all([
      send(returnRequest, body),
      send(returnRequest, { ...body, reason_code: "other" }),
    ])
    expect([a.code, b.code].sort()).toEqual([202, 409])
    expect([a, b].find((r) => r.code === 409).body.code).toBe(
      "return_already_requested"
    )
    expect(mocks.createReturn).toHaveBeenCalledTimes(1)
  })

  it("busy order 409 order_busy, locking down 503, nothing created", async () => {
    orderItems = ordered.lines
    lockFault = (phase) => {
      if (phase === "before") throw new Error("Timed-out acquiring lock.")
    }
    const busy = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
    })
    expect([busy.code, busy.body.code]).toEqual([409, "order_busy"])
    lockFault = (phase) => {
      if (phase === "before") throw new Error("redis down")
    }
    const down = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
    })
    expect([down.code, down.body.code]).toEqual([503, "unavailable"])
    expect(mocks.createReturn).not.toHaveBeenCalled()
  })

  it("a lock-release failure after the request is saved still answers 202", async () => {
    orderItems = ordered.lines
    mocks.createReturn.mockResolvedValue(created)
    lockFault = (phase) => {
      if (phase === "after") throw new Error("release failed")
    }
    const r = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
    })
    expect([r.code, r.body]).toEqual([
      202,
      { status: "under_review", return_request_id: "pprtn_1" },
    ])
    expect(logs()).toContain("return.lock_release_failed")
    expect(logs()).not.toContain("guest@example.test")
  })
})

describe("POST order-lines", () => {
  const items = [
    { id: "ordli_1", title: "Mug", variant_title: "Blue", quantity: 3 },
    { id: "ordli_2", title: "Plate", variant_title: null, quantity: 1 },
  ]

  it("answers lines with the returnable quantity for an order_token proof", async () => {
    orderItems = items
    returns = [
      {
        status: "under_review",
        lines: [{ order_line_id: "ordli_1", quantity: 2 }],
      },
      {
        status: "rejected",
        lines: [{ order_line_id: "ordli_2", quantity: 1 }],
      },
    ]
    const r = await send(orderLines, { order: proof(TOKEN) })
    expect([r.code, r.body]).toEqual([
      200,
      {
        lines: [
          {
            order_line_id: "ordli_1",
            title: "Mug",
            variant_title: "Blue",
            quantity: 3,
            returnable_quantity: 1,
          },
          {
            order_line_id: "ordli_2",
            title: "Plate",
            variant_title: null,
            quantity: 1,
            returnable_quantity: 1,
          },
        ],
      },
    ])
  })

  it("an e-mail-only proof gets the same 404 as an unknown order (IR-W2-70 High)", async () => {
    orderItems = items
    const emailOnly = await send(orderLines, { order: proof() })
    expect([emailOnly.code, emailOnly.body]).toEqual([404, NOT_FOUND])
    const wrongToken = await send(orderLines, {
      order: proof({ order_ref: "REF_GOOD", token: "nope" }),
    })
    expect([wrongToken.code, wrongToken.body]).toEqual([404, NOT_FOUND])
    orders = []
    const unknown = await send(orderLines, { order: proof(TOKEN) })
    expect([unknown.code, unknown.body]).toEqual([404, NOT_FOUND])
    expect(JSON.stringify(emailOnly.body)).not.toContain("Mug")
    expect((await send(orderLines, {})).code).toBe(400)
  })
})

describe("POST privacy-request", () => {
  const ok = {
    case_id: "scase_1",
    request_id: "preq_1",
    identity: "none",
    ack: { reason: "sent" },
  }

  it("runs the intake as a privacy request and answers received", async () => {
    mocks.handleContact.mockResolvedValue(ok)
    const r = await send(privacy, {
      kind: "deletion",
      email: "Person@Example.test",
      language: "de",
      order_ref: "REF_GOOD",
      token: "tok",
    })
    expect([r.code, r.body]).toEqual([202, RECEIVED])
    const [, store, body] = mocks.handleContact.mock.calls[0]
    expect(store).toBe("sc_a")
    expect(body).toMatchObject({
      topic: "privacy_request",
      privacy_kind: "deletion",
      email: "person@example.test",
      message: DEFAULT_PRIVACY_TEXT.deletion,
      order_ref: "REF_GOOD",
    })
    // The intake's identity port goes through order_access.
    const deps = mocks.handleContact.mock.calls[0][0]
    expect(await deps.identity.resolveAccess("REF_GOOD", "tok")).toBe("cart_1")
  })

  it("keeps the customer's text and logs no request id when none was made", async () => {
    mocks.handleContact.mockResolvedValue({ ...ok, request_id: undefined })
    await send(privacy, {
      kind: "access",
      email: "p@example.test",
      language: "en",
      message: "Mijn data",
    })
    expect(mocks.handleContact.mock.calls[0][2].message).toBe("Mijn data")
    expect(logs()).toContain("privacy_request_id=none")
  })

  it("answers 503 without a hash key, 429 over the address limit, rethrows other errors", async () => {
    const { EmailHashKeyMissing } = jest.requireActual(
      "../../../../../lib/support-intake/email"
    )
    mocks.emailHash.mockImplementationOnce(() => {
      throw new EmailHashKeyMissing()
    })
    const body = { kind: "access", email: "p@example.test", language: "en" }
    const r = await send(privacy, body)
    expect([r.code, r.body.code]).toEqual([503, "intake_unavailable"])
    mocks.emailHash.mockImplementationOnce(() => {
      throw new Error("other")
    })
    await expect(privacy(req(body), res())).rejects.toThrow("other")
    process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "1"
    mocks.handleContact.mockResolvedValue(ok)
    expect((await send(privacy, body)).code).toBe(202)
    expect((await send(privacy, body)).code).toBe(429)
    expect((await send(privacy, { ...body, kind: "correction" })).code).toBe(
      400
    )
  })
})

describe("cooldowns (IR-W2-54 L1, L2)", () => {
  it("a repeated privacy request of the same kind creates nothing", async () => {
    mocks.handleContact.mockResolvedValue({
      case_id: "scase_1",
      request_id: "preq_1",
      identity: "none",
      ack: { reason: "sent" },
    })
    const body = { kind: "deletion", email: "p@example.test", language: "en" }
    expect((await send(privacy, body)).body).toEqual(RECEIVED)
    expect((await send(privacy, body)).body).toEqual(RECEIVED)
    expect(mocks.handleContact).toHaveBeenCalledTimes(1)
    await send(privacy, { ...body, kind: "access" })
    expect(mocks.handleContact).toHaveBeenCalledTimes(2)
    expect(logs()).toContain("privacy.duplicate")
  })

  it("a repeated sign-up neither writes nor mails within the cooldown", async () => {
    mocks.signupFlow.mockResolvedValue({ simulated: true })
    expect((await send(signup, { email: "c@example.test" })).body).toEqual(
      RECEIVED
    )
    expect((await send(signup, { email: "C@example.test" })).body).toEqual(
      RECEIVED
    )
    expect(mocks.signupFlow).toHaveBeenCalledTimes(1)
    expect(logs()).toContain("signup.cooldown")
  })
})

describe("POST marketing/consent/signup", () => {
  it("asks for double opt-in and always answers received", async () => {
    mocks.signupFlow.mockResolvedValue({
      subject_key: "msub_x",
      status: "confirmed",
      simulated: true,
    })
    const r = await send(signup, { email: "news@example.test", language: "nl" })
    expect([r.code, r.body]).toEqual([202, RECEIVED])
    const [ctx, input] = mocks.signupFlow.mock.calls[0]
    expect(ctx).toMatchObject({
      store_id: "sc_a",
      actor: { type: "system", id: "customer_self_service" },
    })
    expect(input).toMatchObject({
      address: "news@example.test",
      source: "signup_form",
    })
    expect(input.evidence_ref).toMatch(/^storefront_signup:\d+:[0-9a-f-]{36}$/)
  })

  it("answers 503 without a consent key and 429 over the address limit", async () => {
    process.env.MARKETING_CONSENT_HASH_KEY = "short"
    const r = await send(signup, { email: "news@example.test" })
    expect([r.code, r.body.code]).toEqual([503, "signup_unavailable"])
    process.env.MARKETING_CONSENT_HASH_KEY =
      "unit-spec-consent-hmac-value-long-enough"
    process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "1"
    mocks.signupFlow.mockResolvedValue({ simulated: true })
    expect((await send(signup, { email: "n2@example.test" })).code).toBe(202)
    expect((await send(signup, { email: "N2@example.test" })).code).toBe(429)
    expect((await send(signup, { email: "not-an-address" })).code).toBe(400)
  })
})

// The consent confirm route stays main's SEC-0915-21 route (one 400
// `confirmation_failed`, IP failure limit); its tests are in
// ../../marketing/__tests__/consent-confirm.unit.spec.ts (INT-W2-C).
