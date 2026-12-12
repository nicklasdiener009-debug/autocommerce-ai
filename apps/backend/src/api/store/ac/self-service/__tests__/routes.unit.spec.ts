import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { POST as cancel } from "../cancel-request/route"
import { POST as orderLines } from "../order-lines/route"
import { POST as returnRequest } from "../return-request/route"
import { POST as privacy, DEFAULT_PRIVACY_TEXT } from "../privacy-request/route"
import { POST as signup } from "../../marketing/consent/signup/route"
import {
  POST as confirm,
  INVALID_LINK,
} from "../../marketing/consent/confirm/route"
import { SELF_SERVICE_PATHS, sendKnown } from "../shared"
import { ORDER_ACCESS_MODULE } from "../../../../../modules/order-access"
import { POST_PURCHASE_MODULE } from "../../../../../modules/post-purchase"
import { ORDER_OPS_MODULE } from "../../../../../modules/order-ops"
import { NOT_FOUND, RECEIVED } from "../../../../../lib/self-service"

/**
 * The self-service store routes with every service replaced by a fake
 * (R-032 coverage for src/api/store/ac). The HTTP spec
 * integration-tests/http/self-service.spec.ts runs them for real. All data
 * is synthetic.
 */

const mocks = {
  createReturn: jest.fn(),
  listReturns: jest.fn(),
  handleContact: jest.fn(),
  signupFlow: jest.fn(),
  confirmFlow: jest.fn(),
  emailHash: jest.fn(),
}

jest.mock("../../../../../workflows/post-purchase/flows", () => ({
  createReturn: (...a: unknown[]) => mocks.createReturn(...a),
}))
jest.mock("../../../../../lib/support-intake/intake", () => ({
  handleContact: (...a: unknown[]) => mocks.handleContact(...a),
}))
jest.mock("../../../../../workflows/marketing-ops/flows", () => ({
  signupFlow: (...a: unknown[]) => mocks.signupFlow(...a),
  confirmFlow: (...a: unknown[]) => mocks.confirmFlow(...a),
}))
jest.mock("../../../../../lib/support-intake/email", () => {
  const actual = jest.requireActual("../../../../../lib/support-intake/email")
  return {
    ...actual,
    emailHash: (...a: unknown[]) => mocks.emailHash(...a),
  }
})

type Order = { id: string; email: string; sales_channel_id: string }
let orders: Order[]
let items: unknown[]
let opsStatus: string | null
let transitions: unknown[]
let logger: Record<string, jest.Mock>
let ipSeq = 0

const scope = () => {
  const registry: Record<string, unknown> = {
    [ContainerRegistrationKeys.LOGGER]: logger,
    [ContainerRegistrationKeys.QUERY]: {
      graph: async (cfg: any) => {
        if (cfg.entity === "order_cart")
          return { data: [{ order_id: "order_1" }] }
        if (cfg.entity === "order" && cfg.filters.id)
          return {
            data:
              cfg.filters.sales_channel_id === "sc_a"
                ? [{ id: cfg.filters.id, items }]
                : [],
          }
        return {
          data: orders.filter(
            (o) => o.sales_channel_id === cfg.filters.sales_channel_id
          ),
        }
      },
    },
    [ORDER_ACCESS_MODULE]: {
      resolveAccess: async (ref: string, token: string) =>
        ref === "REF_GOOD" && token === "tok" ? "cart_1" : null,
    },
    [POST_PURCHASE_MODULE]: {
      listReturns: async (f: unknown) => mocks.listReturns(f),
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

const saved = { ...process.env }
beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset()
  mocks.emailHash.mockReturnValue("a".repeat(64))
  orders = [
    { id: "order_1", email: "guest@example.test", sales_channel_id: "sc_a" },
  ]
  items = [
    { id: "ordli_1", title: "Mug", variant_title: "Blue", quantity: 2 },
    {
      id: "ordli_2",
      title: "Plate",
      variant_title: null,
      quantity: { numeric: 1 },
    },
  ]
  mocks.listReturns.mockResolvedValue([])
  opsStatus = "routed"
  transitions = []
  logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  delete process.env.REDIS_URL
  process.env.SELF_SERVICE_IP_RATE_LIMIT = "1000"
  process.env.SELF_SERVICE_ORDER_RATE_LIMIT = "1000"
  process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "1000"
  process.env.RATE_LIMIT_PREFIX = `ss-unit-${++ipSeq}`
  process.env.MARKETING_CONSENT_HASH_KEY =
    "unit-spec-consent-hmac-value-long-enough"
})
afterAll(() => {
  process.env = saved
})

describe("shared steps", () => {
  it("lists the six paths", () => {
    expect(SELF_SERVICE_PATHS).toHaveLength(6)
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
    for (const h of [cancel, returnRequest, privacy, signup, confirm]) {
      const r = await send(h, {}, [])
      expect([r.code, r.body.code]).toEqual([400, "store_scope_required"])
    }
  })

  it("refuses over the per-order limit, before the proof is checked", async () => {
    process.env.SELF_SERVICE_ORDER_RATE_LIMIT = "1"
    expect(
      (await send(cancel, { order: proof({ email: "x@example.test" }) })).code
    ).toBe(404)
    expect((await send(cancel, { order: proof() })).code).toBe(429)
  })

  it("sendKnown answers listed codes and rethrows the rest", () => {
    const r = res()
    sendKnown(r, Object.assign(new Error("m"), { code: "a", status: 409 }), [
      "a",
    ])
    expect([r.code, r.body]).toEqual([409, { code: "a", message: "m" }])
    expect(() => sendKnown(res(), new Error("x"), ["a"])).toThrow("x")
    expect(() =>
      sendKnown(
        res(),
        Object.assign(new Error("y"), { code: "b", status: 409 }),
        ["a"]
      )
    ).toThrow("y")
  })
})

describe("POST cancel-request", () => {
  it("records the request and logs no personal data", async () => {
    const r = await send(cancel, { order: proof(), reason: "changed_mind" })
    expect([r.code, r.body]).toEqual([
      202,
      { status: "cancellation_requested" },
    ])
    expect(transitions).toEqual([
      expect.objectContaining({
        expected_from: "routed",
        path: ["cancellation_requested"],
        reason_code: "customer_cancel:order_email:changed_mind",
      }),
    ])
    expect(logs()).toContain("cancel.requested")
    expect(logs().toLowerCase()).not.toContain("guest@example.test")
  })

  it("answers one 404 for unknown, wrong e-mail and wrong token", async () => {
    for (const p of [
      proof({ display_id: 8 }),
      proof({ email: "other@example.test" }),
      proof({ order_ref: "REF_GOOD", token: "bad" }),
    ]) {
      orders = p.display_id === 8 ? [] : orders
      const r = await send(cancel, { order: p })
      expect([r.code, r.body]).toEqual([404, NOT_FOUND])
    }
    expect(transitions).toEqual([])
  })

  it("creates the missing order_ops record first", async () => {
    opsStatus = null
    const r = await send(cancel, { order: proof() })
    expect(r.code).toBe(202)
    expect(transitions).toEqual([
      expect.objectContaining({ expected_from: "received" }),
    ])
  })

  it("refuses with 409 not_cancellable", async () => {
    opsStatus = "fulfilled"
    const r = await send(cancel, {
      order: proof({ order_ref: "REF_GOOD", token: "tok" }),
    })
    expect([r.code, r.body.code]).toEqual([409, "not_cancellable"])
  })
})

describe("POST return-request", () => {
  const created = {
    created: true,
    return_request: { id: "pprtn_1", status: "under_review" },
  }

  it("returns the whole returnable remainder when no lines are given", async () => {
    mocks.listReturns.mockResolvedValue([
      {
        status: "under_review",
        idempotency_key: "other",
        lines: [{ order_line_id: "ordli_1", quantity: 1 }],
      },
      {
        status: "rejected",
        idempotency_key: "other2",
        lines: [{ order_line_id: "ordli_2", quantity: 1 }],
      },
    ])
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
      lines: [
        { order_line_id: "ordli_1", quantity: 1 },
        { order_line_id: "ordli_2", quantity: 1 },
      ],
      actor: { type: "system", id: "customer_self_service:order_email" },
    })
    expect(input.idempotency_key).toMatch(/^selfsvc:[0-9a-f]{40}$/)
  })

  it("accepts lines from the order-lines list", async () => {
    mocks.createReturn.mockResolvedValue(created)
    const r = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
      lines: [{ order_line_id: "ordli_1", quantity: 2 }],
    })
    expect(r.code).toBe(202)
    expect(mocks.createReturn.mock.calls[0][1].lines).toEqual([
      { order_line_id: "ordli_1", quantity: 2 },
    ])
  })

  it("refuses unknown lines and over-quantity before the workflow", async () => {
    mocks.listReturns.mockResolvedValue([
      {
        status: "authorised",
        idempotency_key: "other",
        lines: [{ order_line_id: "ordli_1", quantity: 1 }],
      },
    ])
    const over = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
      lines: [{ order_line_id: "ordli_1", quantity: 2 }],
    })
    expect([over.code, over.body.code]).toEqual([409, "quantity_exceeds_order"])
    const unknown = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
      lines: [{ order_line_id: "ordli_other", quantity: 1 }],
    })
    expect([unknown.code, unknown.body.code]).toEqual([
      409,
      "line_not_in_order",
    ])
    const twice = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
      lines: [
        { order_line_id: "ordli_2", quantity: 1 },
        { order_line_id: "ordli_2", quantity: 1 },
      ],
    })
    expect([twice.code, twice.body.code]).toEqual([409, "line_not_in_order"])
    expect(mocks.createReturn).not.toHaveBeenCalled()
  })

  it("answers a repeat of an accepted request without checking the held quantity", async () => {
    mocks.createReturn.mockResolvedValue({ ...created, created: false })
    const lines = [{ order_line_id: "ordli_1", quantity: 2 }]
    const { returnKey } = jest.requireActual("../../../../../lib/self-service")
    mocks.listReturns.mockResolvedValue([
      {
        status: "under_review",
        idempotency_key: `sc_a:${returnKey("order_1", lines, "damaged")}`,
        lines,
      },
    ])
    const r = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
      lines,
    })
    expect(r.code).toBe(202)
  })

  it("answers 409 nothing_returnable when every line is held, 404 without lines", async () => {
    mocks.listReturns.mockResolvedValue([
      {
        status: "closed",
        idempotency_key: "other",
        lines: [
          { order_line_id: "ordli_1", quantity: 2 },
          { order_line_id: "ordli_2", quantity: 1 },
        ],
      },
    ])
    const held = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
    })
    expect([held.code, held.body.code]).toEqual([409, "nothing_returnable"])
    items = []
    const none = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
    })
    expect([none.code, none.body]).toEqual([404, NOT_FOUND])
    expect(mocks.createReturn).not.toHaveBeenCalled()
  })

  it("maps the workflow's refusals", async () => {
    mocks.createReturn.mockRejectedValue(
      Object.assign(new Error("too many"), {
        code: "quantity_exceeds_order",
        status: 409,
      })
    )
    const r = await send(returnRequest, {
      order: proof(),
      reason_code: "damaged",
      lines: [{ order_line_id: "ordli_1", quantity: 1 }],
    })
    expect([r.code, r.body.code]).toEqual([409, "quantity_exceeds_order"])
  })

  it("stops at a failed proof and rethrows unknown errors", async () => {
    orders = []
    expect(
      (await send(returnRequest, { order: proof(), reason_code: "damaged" }))
        .code
    ).toBe(404)
    orders = [
      { id: "order_1", email: "guest@example.test", sales_channel_id: "sc_a" },
    ]
    mocks.createReturn.mockRejectedValue(new Error("db down"))
    await expect(
      returnRequest(req({ order: proof(), reason_code: "damaged" }), res())
    ).rejects.toThrow("db down")
    expect((await send(returnRequest, { order: proof() })).code).toBe(400)
  })
})

describe("POST order-lines", () => {
  it("lists ids, titles, quantities and the returnable quantity", async () => {
    mocks.listReturns.mockResolvedValue([
      {
        status: "requested",
        idempotency_key: "k",
        lines: [{ order_line_id: "ordli_1", quantity: 1 }],
      },
      {
        status: "cancelled",
        idempotency_key: "k2",
        lines: [{ order_line_id: "ordli_2", quantity: 1 }],
      },
    ])
    const r = await send(orderLines, { order: proof() })
    expect([r.code, r.body]).toEqual([
      200,
      {
        lines: [
          {
            order_line_id: "ordli_1",
            title: "Mug",
            variant_title: "Blue",
            quantity: 2,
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

  it("gives the same 404 for a failed proof and refuses a bad body", async () => {
    orders = []
    expect((await send(orderLines, { order: proof() })).body).toEqual(NOT_FOUND)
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
    expect(input.evidence_ref).toMatch(/^storefront_signup:\d+$/)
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

describe("POST marketing/consent/confirm", () => {
  const link = {
    store_id: "sc_a",
    subject_key: "msub_" + "a".repeat(64),
    token: "t".repeat(32),
  }

  it("confirms with the key's store", async () => {
    mocks.confirmFlow.mockResolvedValue({ status: "confirmed", written: true })
    const r = await send(confirm, link)
    expect([r.code, r.body]).toEqual([200, { status: "confirmed" }])
    expect(mocks.confirmFlow.mock.calls[0][1]).toEqual({
      subject_key: link.subject_key,
      token: link.token,
    })
  })

  it("answers one 400 for every failed link and rethrows other errors", async () => {
    for (const b of [
      undefined,
      { ...link, store_id: "sc_b" },
      { ...link, token: "short" },
    ]) {
      const r = await send(confirm, b)
      expect([r.code, r.body]).toEqual([400, INVALID_LINK])
    }
    mocks.confirmFlow.mockRejectedValue(
      Object.assign(new Error("x"), { status: 400 })
    )
    expect((await send(confirm, link)).body).toEqual(INVALID_LINK)
    mocks.confirmFlow.mockRejectedValue(new Error("db"))
    await expect(confirm(req(link), res())).rejects.toThrow("db")
    mocks.confirmFlow.mockRejectedValue(null)
    await expect(confirm(req(link), res())).rejects.toBeNull()
  })
})
