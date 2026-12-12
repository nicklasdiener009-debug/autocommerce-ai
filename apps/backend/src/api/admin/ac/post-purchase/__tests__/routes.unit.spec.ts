import { PostPurchaseError } from "../../../../../lib/post-purchase/errors"
import {
  sendError,
  parse,
  routeId,
  refundCreateBody,
  returnCreateBody,
  returnTransitionBody,
  refundActionBody,
} from "../shared"
import { GET as listRefunds, POST as createRefundRoute } from "../refunds/route"
import { GET as getRefund } from "../refunds/[id]/route"
import { POST as refundAction } from "../refunds/[id]/[action]/route"
import { GET as listReturns, POST as createReturnRoute } from "../returns/route"
import { GET as getReturn } from "../returns/[id]/route"
import { POST as decide } from "../returns/[id]/decide/route"
import { POST as transition } from "../returns/[id]/transition/route"
import { GET as listRisk, POST as assess } from "../risk/route"

const flows = {
  createRefund: jest.fn(),
  executeRefund: jest.fn(),
  reconcileRefund: jest.fn(),
  cancelRefund: jest.fn(),
  retryRefund: jest.fn(),
  createReturn: jest.fn(),
  decideReturn: jest.fn(),
  advanceReturn: jest.fn(),
  screenOrderRisk: jest.fn(),
}
jest.mock("../../../../../workflows/post-purchase/flows", () => ({
  createRefund: (...a: unknown[]) => flows.createRefund(...a),
  executeRefund: (...a: unknown[]) => flows.executeRefund(...a),
  reconcileRefund: (...a: unknown[]) => flows.reconcileRefund(...a),
  cancelRefund: (...a: unknown[]) => flows.cancelRefund(...a),
  retryRefund: (...a: unknown[]) => flows.retryRefund(...a),
  createReturn: (...a: unknown[]) => flows.createReturn(...a),
  decideReturn: (...a: unknown[]) => flows.decideReturn(...a),
  advanceReturn: (...a: unknown[]) => flows.advanceReturn(...a),
  screenOrderRisk: (...a: unknown[]) => flows.screenOrderRisk(...a),
}))

const svc = {
  listRefunds: jest.fn(),
  getRefund: jest.fn(),
  listReturns: jest.fn(),
  getReturn: jest.fn(),
  listRiskResults: jest.fn(),
}
const users = { listUsers: jest.fn() }
const channels = { listSalesChannels: jest.fn() }
const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: {},
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: {
      resolve: (k: string) =>
        k === "user"
          ? users
          : k === "sales_channel"
            ? channels
            : k === "post_purchase"
              ? svc
              : undefined,
    },
    ...over,
  }) as any
const apiKey = { actor_type: "api-key", actor_id: "apk_1" }
const admin = { type: "admin", id: "user_1" }

beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
  channels.listSalesChannels.mockResolvedValue([{ id: "store_1" }])
})

describe("sendError", () => {
  it("passes only the safe detail keys of a PostPurchaseError", () => {
    const r = res()
    sendError(
      r,
      new PostPurchaseError("refund_exceeds_captured", 409, "too much", {
        capacity_minor: 100,
        reasons: ["a"],
        customer_email: "x@example.com",
        card: "4242",
      })
    )
    expect(r.statusCode).toBe(409)
    expect(r.body).toEqual({
      code: "refund_exceeds_captured",
      message: "too much",
      capacity_minor: 100,
      reasons: ["a"],
    })
  })

  it("maps a plain object that lost its class at a workflow boundary", () => {
    const r = res()
    sendError(r, {
      code: "approval_required",
      status: 403,
      message: "m",
      details: { approval_request_id: "a1" },
    })
    expect(r.statusCode).toBe(403)
    expect(r.body).toEqual({
      code: "approval_required",
      message: "m",
      approval_request_id: "a1",
    })
  })

  it("rethrows 5xx-looking, malformed-code and non-error values", () => {
    for (const e of [
      { code: "x_y", status: 500, message: "m" },
      { code: "Bad-Code", status: 409, message: "m" },
      { code: "a", status: 409, message: "m" },
      new Error("boom"),
      null,
    ])
      expect(() => sendError(res(), e)).toThrow()
  })
})

describe("scoping and parsing", () => {
  it("404 store_not_found when the store does not exist, and no workflow runs", async () => {
    channels.listSalesChannels.mockResolvedValue([])
    const r = res()
    await createRefundRoute(
      req({
        body: {
          store_id: "store_x",
          order_id: "o_1",
          amount_minor: 100,
          currency: "eur",
          reason_code: "customer_return",
          idempotency_key: "idem-key-1",
        },
      }),
      r
    )
    expect(r.statusCode).toBe(404)
    expect(r.body.code).toBe("store_not_found")
    expect(flows.createRefund).not.toHaveBeenCalled()
  })

  it("parse truncates the message and treats undefined as {}", () => {
    const r = res()
    expect(parse(refundActionBody, undefined, r)).toBeUndefined()
    expect(r.body.message).toMatch(/^store_id:/)
  })

  it("routeId 404s malformed or missing ids", () => {
    for (const params of [{}, { id: "a b" }, { id: "" }, undefined]) {
      const r = res()
      expect(routeId(req({ params }), r, "id", "refund")).toBeUndefined()
      expect(r.statusCode).toBe(404)
    }
  })

  it("refund amounts: only positive safe integers", () => {
    const ok = {
      store_id: "s",
      order_id: "o",
      amount_minor: 1,
      currency: "eur",
      reason_code: "customer_return",
      idempotency_key: "idem-key-1",
    }
    expect(refundCreateBody.safeParse(ok).success).toBe(true)
    for (const amount_minor of [
      0,
      -5,
      1.5,
      Number.MAX_SAFE_INTEGER + 2,
      "10",
      NaN,
    ])
      expect(refundCreateBody.safeParse({ ...ok, amount_minor }).success).toBe(
        false
      )
    for (const currency of ["EUR", "eu", "euro"])
      expect(refundCreateBody.safeParse({ ...ok, currency }).success).toBe(
        false
      )
    for (const idempotency_key of [
      "short",
      "bad key with spaces",
      "x".repeat(129),
    ])
      expect(
        refundCreateBody.safeParse({ ...ok, idempotency_key }).success
      ).toBe(false)
  })

  it("return lines: 1..100 lines, quantity 1..1000, strict", () => {
    const line = { order_line_id: "l1", quantity: 1 }
    const base = {
      store_id: "s",
      order_id: "o",
      reason_code: "damaged",
      idempotency_key: "idem-key-1",
    }
    expect(returnCreateBody.safeParse({ ...base, lines: [line] }).success).toBe(
      true
    )
    expect(returnCreateBody.safeParse({ ...base, lines: [] }).success).toBe(
      false
    )
    expect(
      returnCreateBody.safeParse({ ...base, lines: Array(101).fill(line) })
        .success
    ).toBe(false)
    for (const quantity of [0, 1001, 1.5])
      expect(
        returnCreateBody.safeParse({ ...base, lines: [{ ...line, quantity }] })
          .success
      ).toBe(false)
    expect(
      returnCreateBody.safeParse({ ...base, lines: [{ ...line, price: 1 }] })
        .success
    ).toBe(false)
  })

  it("transition targets exclude the review states and evidence refs are charset-limited", () => {
    const b = { store_id: "s", to: "received", reason_code: "ok_code" }
    expect(returnTransitionBody.safeParse(b).success).toBe(true)
    for (const to of ["authorised", "rejected", "requested"])
      expect(returnTransitionBody.safeParse({ ...b, to }).success).toBe(false)
    expect(
      returnTransitionBody.safeParse({ ...b, evidence_ref: "a b" }).success
    ).toBe(false)
    expect(
      returnTransitionBody.safeParse({ ...b, evidence_ref: "x".repeat(201) })
        .success
    ).toBe(false)
    expect(
      returnTransitionBody.safeParse({ ...b, reason_code: "Bad" }).success
    ).toBe(false)
  })
})

describe("every POST needs a signed-in admin user", () => {
  const ok = { store_id: "store_1" }
  const posts: [
    string,
    any,
    Record<string, unknown>,
    Record<string, unknown>,
  ][] = [
    [
      "refund create",
      createRefundRoute,
      {},
      {
        ...ok,
        order_id: "o",
        amount_minor: 1,
        currency: "eur",
        reason_code: "customer_return",
        idempotency_key: "idem-key-1",
      },
    ],
    ["refund action", refundAction, { id: "r1", action: "execute" }, ok],
    [
      "return create",
      createReturnRoute,
      {},
      {
        ...ok,
        order_id: "o",
        lines: [{ order_line_id: "l", quantity: 1 }],
        reason_code: "damaged",
        idempotency_key: "idem-key-1",
      },
    ],
    [
      "return decide",
      decide,
      { id: "t1" },
      { ...ok, decision: "authorise", reason_code: "fine" },
    ],
    [
      "return transition",
      transition,
      { id: "t1" },
      { ...ok, to: "closed", reason_code: "done" },
    ],
    ["risk assess", assess, {}, { ...ok, order_id: "o" }],
  ]
  it.each(posts)(
    "%s: API key, missing auth and deleted user get 403 and nothing runs",
    async (_n, route, params, body) => {
      for (const auth_context of [apiKey, undefined]) {
        const r = res()
        await route(req({ params, body, auth_context }), r)
        expect(r.statusCode).toBe(403)
      }
      users.listUsers.mockResolvedValue([])
      const r = res()
      await route(req({ params, body }), r)
      expect(r.statusCode).toBe(403)
      for (const f of Object.values(flows)) expect(f).not.toHaveBeenCalled()
    }
  )
})

describe("refund routes", () => {
  const body = {
    store_id: "store_1",
    order_id: "o_1",
    amount_minor: 2500,
    currency: "eur",
    reason_code: "customer_return",
    idempotency_key: "idem-key-1",
  }
  it("201 for new, 200 for an idempotent repeat, actor is the verified user", async () => {
    flows.createRefund.mockResolvedValueOnce({
      created: true,
      refund: { id: "r1" },
    })
    let r = res()
    await createRefundRoute(req({ body }), r)
    expect(r.statusCode).toBe(201)
    expect(flows.createRefund.mock.calls[0][1]).toEqual({
      ...body,
      actor: admin,
    })
    flows.createRefund.mockResolvedValueOnce({
      created: false,
      refund: { id: "r1" },
    })
    r = res()
    await createRefundRoute(req({ body }), r)
    expect(r.statusCode).toBe(200)
  })

  it("an over-capture amount surfaces as 409 with the capacity", async () => {
    flows.createRefund.mockRejectedValue(
      new PostPurchaseError("refund_exceeds_captured", 409, "exceeds", {
        capacity_minor: 1000,
      })
    )
    const r = res()
    await createRefundRoute(req({ body }), r)
    expect(r.statusCode).toBe(409)
    expect(r.body.capacity_minor).toBe(1000)
  })

  it("list is scoped and validated; get uses the store id from the query", async () => {
    svc.listRefunds.mockResolvedValue([{ id: "r1" }])
    let r = res()
    await listRefunds(
      req({ query: { store_id: "store_1", status: "approved", limit: "500" } }),
      r
    )
    expect(r.statusCode).toBe(400) // limit above 200
    r = res()
    await listRefunds(
      req({ query: { store_id: "store_1", status: "approved" } }),
      r
    )
    expect(svc.listRefunds).toHaveBeenCalledWith({
      store_id: "store_1",
      status: "approved",
      limit: 50,
      offset: 0,
    })
    r = res()
    await listRefunds(req({ query: { status: "approved" } }), r)
    expect(r.statusCode).toBe(400) // store_id is mandatory
    svc.getRefund.mockResolvedValue({ id: "r1" })
    r = res()
    await getRefund(
      req({ params: { id: "r1" }, query: { store_id: "store_1" } }),
      r
    )
    expect(svc.getRefund).toHaveBeenCalledWith("r1", "store_1")
    r = res()
    await getRefund(
      req({ params: { id: "a b" }, query: { store_id: "store_1" } }),
      r
    )
    expect(r.statusCode).toBe(404)
    svc.getRefund.mockRejectedValue(
      new PostPurchaseError("refund_not_found", 404, "no")
    )
    r = res()
    await getRefund(
      req({ params: { id: "r2" }, query: { store_id: "store_1" } }),
      r
    )
    expect(r.statusCode).toBe(404)
  })

  it("unknown actions 404 before any body parsing or workflow", async () => {
    const r = res()
    await refundAction(
      req({
        params: { id: "r1", action: "delete" },
        body: { store_id: "store_1" },
      }),
      r
    )
    expect(r.statusCode).toBe(404)
    expect(r.body.message).toBe("action not found")
  })

  it("each action reaches its own workflow with store, id and the verified actor", async () => {
    const calls: [string, jest.Mock][] = [
      ["execute", flows.executeRefund],
      ["reconcile", flows.reconcileRefund],
      ["cancel", flows.cancelRefund],
      ["retry", flows.retryRefund],
    ]
    for (const [action, fn] of calls) {
      fn.mockResolvedValue({ refund: { id: "r1" }, via: action })
      const r = res()
      await refundAction(
        req({
          params: { id: "r1", action },
          body: { store_id: "store_1", approval_id: "apr_1" },
        }),
        r
      )
      expect(r.statusCode).toBe(200)
      const arg = fn.mock.calls[0][1]
      expect(arg).toMatchObject({
        refund_request_id: "r1",
        store_id: "store_1",
        actor: admin,
      })
      // only the money-moving actions take the approval
      expect("approval_id" in arg).toBe(
        action === "execute" || action === "retry"
      )
      for (const [, other] of calls)
        if (other !== fn) expect(other).not.toHaveBeenCalled()
      jest.clearAllMocks()
    }
  })

  it("cancel defaults the reason and wraps the refund; execute refusals keep their code", async () => {
    flows.cancelRefund.mockResolvedValue({ id: "r1" })
    let r = res()
    await refundAction(
      req({
        params: { id: "r1", action: "cancel" },
        body: { store_id: "store_1" },
      }),
      r
    )
    expect(flows.cancelRefund.mock.calls[0][1].reason_code).toBe(
      "admin_cancelled"
    )
    expect(r.body).toEqual({ refund: { id: "r1" } })
    flows.executeRefund.mockRejectedValue(
      new PostPurchaseError("approval_required", 403, "needs approval", {
        approval_request_id: "a9",
      })
    )
    r = res()
    await refundAction(
      req({
        params: { id: "r1", action: "execute" },
        body: { store_id: "store_1" },
      }),
      r
    )
    expect(r.statusCode).toBe(403)
    expect(r.body).toMatchObject({
      code: "approval_required",
      approval_request_id: "a9",
    })
  })

  it("a body with an unexpected key is refused before the workflow", async () => {
    const r = res()
    await refundAction(
      req({
        params: { id: "r1", action: "execute" },
        body: { store_id: "store_1", amount_minor: 1 },
      }),
      r
    )
    expect(r.statusCode).toBe(400)
    expect(flows.executeRefund).not.toHaveBeenCalled()
  })
})

describe("return routes", () => {
  it("create: 201 / 200 and the verified actor", async () => {
    const body = {
      store_id: "store_1",
      order_id: "o",
      lines: [{ order_line_id: "l", quantity: 2 }],
      reason_code: "damaged",
      idempotency_key: "idem-key-1",
    }
    flows.createReturn.mockResolvedValueOnce({
      created: true,
      return_request: { id: "t1" },
    })
    let r = res()
    await createReturnRoute(req({ body }), r)
    expect(r.statusCode).toBe(201)
    expect(flows.createReturn.mock.calls[0][1].actor).toEqual(admin)
    flows.createReturn.mockResolvedValueOnce({
      created: false,
      return_request: { id: "t1" },
    })
    r = res()
    await createReturnRoute(req({ body }), r)
    expect(r.statusCode).toBe(200)
    expect(r.body).toEqual({ return_request: { id: "t1" } })
  })

  it("list and get are store-scoped", async () => {
    svc.listReturns.mockResolvedValue([])
    let r = res()
    await listReturns(
      req({ query: { store_id: "store_1", status: "nope" } }),
      r
    )
    expect(r.statusCode).toBe(400)
    r = res()
    await listReturns(req({ query: { store_id: "store_1" } }), r)
    expect(r.body).toEqual({ returns: [] })
    svc.getReturn.mockResolvedValue({ id: "t1" })
    r = res()
    await getReturn(
      req({ params: { id: "t1" }, query: { store_id: "store_1" } }),
      r
    )
    expect(svc.getReturn).toHaveBeenCalledWith("t1", "store_1")
    r = res()
    await getReturn(req({ params: { id: "t1" }, query: {} }), r)
    expect(r.statusCode).toBe(400)
  })

  it("decide: validates decision and passes the approval id; governance refusal is 403", async () => {
    let r = res()
    await decide(
      req({
        params: { id: "t1" },
        body: { store_id: "store_1", decision: "approve", reason_code: "ok" },
      }),
      r
    )
    expect(r.statusCode).toBe(400)
    flows.decideReturn.mockResolvedValueOnce({ id: "t1", status: "authorised" })
    r = res()
    await decide(
      req({
        params: { id: "t1" },
        body: {
          store_id: "store_1",
          decision: "authorise",
          reason_code: "ok",
          approval_id: "apr_1",
        },
      }),
      r
    )
    expect(flows.decideReturn.mock.calls[0][1]).toMatchObject({
      return_request_id: "t1",
      approval_id: "apr_1",
      actor: admin,
    })
    flows.decideReturn.mockRejectedValueOnce(
      new PostPurchaseError("governance_denied", 403, "denied", {
        reasons: ["limit"],
      })
    )
    r = res()
    await decide(
      req({
        params: { id: "t1" },
        body: { store_id: "store_1", decision: "authorise", reason_code: "ok" },
      }),
      r
    )
    expect(r.statusCode).toBe(403)
    expect(r.body.reasons).toEqual(["limit"])
  })

  it("transition: bad id 404, state refusal 409, success wraps the return", async () => {
    const body = { store_id: "store_1", to: "received", reason_code: "arrived" }
    let r = res()
    await transition(req({ params: { id: "a b" }, body }), r)
    expect(r.statusCode).toBe(404)
    flows.advanceReturn.mockRejectedValueOnce(
      new PostPurchaseError("invalid_transition", 409, "no")
    )
    r = res()
    await transition(req({ params: { id: "t1" }, body }), r)
    expect(r.statusCode).toBe(409)
    flows.advanceReturn.mockResolvedValueOnce({ id: "t1" })
    r = res()
    await transition(req({ params: { id: "t1" }, body }), r)
    expect(r.body).toEqual({ return_request: { id: "t1" } })
  })
})

describe("risk routes", () => {
  it("list requires store_id; assess is 201/200", async () => {
    let r = res()
    await listRisk(req(), r)
    expect(r.statusCode).toBe(400)
    svc.listRiskResults.mockResolvedValue([{ id: "x" }])
    r = res()
    await listRisk(req({ query: { store_id: "store_1", order_id: "o" } }), r)
    expect(r.body).toEqual({ assessments: [{ id: "x" }] })
    flows.screenOrderRisk.mockResolvedValueOnce({
      created: true,
      assessment: { id: "a" },
    })
    r = res()
    await assess(req({ body: { store_id: "store_1", order_id: "o" } }), r)
    expect(r.statusCode).toBe(201)
    flows.screenOrderRisk.mockResolvedValueOnce({
      created: false,
      assessment: { id: "a" },
    })
    r = res()
    await assess(req({ body: { store_id: "store_1", order_id: "o" } }), r)
    expect(r.statusCode).toBe(200)
  })

  it("an unexpected workflow failure is not swallowed", async () => {
    flows.screenOrderRisk.mockRejectedValue(new Error("db down"))
    await expect(
      assess(req({ body: { store_id: "store_1", order_id: "o" } }), res())
    ).rejects.toThrow("db down")
  })
})
