import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { OrderOpsError } from "../../../../../modules/order-ops/errors"
import { POST } from "../[order_id]/cancel-decision/route"

const transition = jest.fn()
const get = jest.fn()
const advanceOrder = jest.fn()
const getTrace = jest.fn()
jest.mock("../../../../../workflows/order-ops/deps", () => ({
  orderOpsDeps: () => ({
    store: { get, transition },
    supplier: { service: { getTrace } },
  }),
}))
const check = jest.fn()
const authorize = jest.fn()
jest.mock("../../../../guards/paid-order-cancel", () => ({
  checkOrderCancellable: (...a: unknown[]) => check(...a),
}))
jest.mock("../../../../../lib/ops/governance-port", () => ({
  resolveGovernance: () => ({
    authorize: (...a: unknown[]) => authorize(...a),
  }),
}))
jest.mock("../../../../../workflows/order-ops/flows", () => ({
  advanceOrder: (...a: unknown[]) => advanceOrder(...a),
}))

/** Order payments the route's authorisation check reads. */
let payments: Record<string, unknown>[] = []
/** A per-key mutex like Medusa's locking module (unit fake). */
const held = new Map<string, Promise<void>>()
const lockKeys: string[] = []
let lockFault: ((phase: "before" | "after") => void) | undefined
const locking = {
  execute: async (key: string, fn: () => Promise<unknown>) => {
    lockKeys.push(key)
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
const query = {
  graph: async (c: any) =>
    c.entity === "order_cart"
      ? { data: [{ cart_id: "cart_1" }] }
      : { data: [{ id: "ord_1", payment_collections: [{ payments }] }] },
}
/** Holds `key` until the returned function is called (a webhook capture). */
const hold = (key: string) => {
  let done!: () => void
  const p = locking.execute(key, () => new Promise<void>((r) => (done = r)))
  return async () => {
    done()
    await p
  }
}

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (c: number) => ((r.statusCode = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (body: unknown, opts: { user?: boolean; store?: boolean } = {}) =>
  ({
    params: { order_id: "ord_1" },
    body,
    auth_context:
      opts.user === false ? undefined : { actor_type: "user", actor_id: "u_1" },
    scope: {
      resolve: (k: string) =>
        k === Modules.LOCKING
          ? locking
          : k === ContainerRegistrationKeys.QUERY
            ? query
            : k === "sales_channel"
              ? {
                  listSalesChannels: async () =>
                    opts.store === false ? [] : [{ id: "sc_a" }],
                }
              : { listUsers: async () => [{ id: "u_1" }] },
    },
  }) as never
const ok = {
  store_id: "sc_a",
  decision: "decline",
  reason_code: "outside_policy",
}

beforeEach(() => {
  jest.clearAllMocks()
  payments = [{ id: "pay_1", captured_at: "2026-12-12T10:00:00Z" }]
  lockKeys.length = 0
  lockFault = undefined
  transition.mockResolvedValue({})
  getTrace.mockRejectedValue(
    Object.assign(new Error("supplier order not found"), { code: "not_found" })
  )
  advanceOrder.mockResolvedValue({ reason: "advanced" })
  check.mockResolvedValue({ ok: true })
  authorize.mockResolvedValue({ decision: "allow", policy_version: "v" })
})

describe("POST /admin/ac/order-ops/:order_id/cancel-decision", () => {
  it("decline returns the order to its recorded state and continues it", async () => {
    get.mockResolvedValue({
      status: "cancellation_requested",
      recorded_status: "routed",
    })
    const r = res()
    await POST(req(ok), r)
    expect(r.statusCode).toBe(200)
    expect(transition).toHaveBeenCalledWith({
      order_id: "ord_1",
      store_id: "sc_a",
      expected_from: "cancellation_requested",
      path: ["routed"],
      actor: { type: "admin", id: "u_1" },
      reason_code: "cancel_decline:outside_policy",
    })
    expect(advanceOrder).toHaveBeenCalledTimes(1)
  })
  it("approve moves to cancelled, does not advance", async () => {
    get.mockResolvedValue({
      status: "cancellation_requested",
      recorded_status: "routed",
    })
    const r = res()
    await POST(
      req({ ...ok, decision: "approve", reason_code: "customer_request" }),
      r
    )
    expect(r.statusCode).toBe(200)
    expect(transition.mock.calls[0][0].path).toEqual(["cancelled"])
    expect(transition.mock.calls[0][0].reason_code).toBe(
      "cancel_approve:customer_request"
    )
    expect(advanceOrder).not.toHaveBeenCalled()
  })
  it("409 unless the order is a cancellation request, or decline has no recorded state", async () => {
    for (const row of [
      { status: "routed", recorded_status: null },
      { status: "cancellation_requested", recorded_status: null },
    ]) {
      get.mockResolvedValue(row)
      const r = res()
      await POST(req(ok), r)
      expect([r.statusCode, r.body.code]).toEqual([409, "invalid_state"])
    }
    expect(transition).not.toHaveBeenCalled()
  })
  it("403 without an admin user, 400 for a bad body, 404 for an unknown store", async () => {
    let r = res()
    await POST(req(ok, { user: false }), r)
    expect(r.statusCode).toBe(403)
    for (const b of [
      {},
      { ...ok, decision: "x" },
      { ...ok, extra: 1 },
      { ...ok, reason_code: "Bad Code" },
    ]) {
      r = res()
      await POST(req(b), r)
      expect([r.statusCode, r.body.code]).toEqual([400, "invalid_request"])
    }
    r = res()
    await POST(req(ok, { store: false }), r)
    expect([r.statusCode, r.body.code]).toEqual([404, "store_not_found"])
    expect(transition).not.toHaveBeenCalled()
  })
  it("maps coded module errors (state changed meanwhile)", async () => {
    get.mockResolvedValue({
      status: "cancellation_requested",
      recorded_status: "routed",
    })
    transition.mockRejectedValue(
      new OrderOpsError("state_changed", 409, "changed")
    )
    const r = res()
    await POST(req(ok), r)
    expect([r.statusCode, r.body.code]).toEqual([409, "state_changed"])
  })

  const approve = {
    ...ok,
    decision: "approve",
    reason_code: "customer_request",
  }
  const requested = {
    status: "cancellation_requested",
    recorded_status: "routed",
  }
  it("approve refuses 409 supplier_order_live for every live supplier status, before the paid check and governance (IR-W2-92 M1)", async () => {
    get.mockResolvedValue(requested)
    const live = [
      ["submission_pending", [{ state: "sent" }]],
      ["submission_pending", [{ state: "claimed" }]],
      ["submission_pending", [{ state: "not_sent" }, { state: "uncertain" }]],
      ["submission_uncertain", [{ state: "uncertain" }]],
      ["accepted", [{ state: "accepted" }]],
      ["processing", []],
      ["partially_shipped", []],
      ["shipped", []],
      ["delivered", []],
      ["manual_intervention", []],
      ["cancellation_requested", []],
      ["draft", [{ state: "claimed" }]],
    ] as const
    for (const [status, submissions] of live) {
      getTrace.mockResolvedValueOnce({
        supplier_orders: [
          { id: "so_dead", status: "rejected", submissions: [] },
          { id: "so_1", status, submissions },
        ],
      })
      const r = res()
      await POST(req(approve), r)
      expect([
        status,
        r.statusCode,
        r.body.code,
        r.body.supplier_order_id,
      ]).toEqual([status, 409, "supplier_order_live", "so_1"])
    }
    expect(getTrace).toHaveBeenCalledWith("ord_1", "sc_a")
    expect(check).not.toHaveBeenCalled()
    expect(authorize).not.toHaveBeenCalled()
    expect(transition).not.toHaveBeenCalled()
  })
  it("approve goes on when no supplier order was bought: pre-purchase, dead, retry-waiting or none", async () => {
    get.mockResolvedValue(requested)
    getTrace.mockResolvedValueOnce({
      supplier_orders: [
        { id: "so_1", status: "draft", submissions: [] },
        { id: "so_2", status: "awaiting_approval", submissions: [] },
        { id: "so_3", status: "blocked_by_policy", submissions: [] },
        {
          id: "so_4",
          status: "cancelled",
          submissions: [{ state: "accepted" }],
        },
        {
          id: "so_5",
          status: "rejected",
          submissions: [{ state: "rejected" }],
        },
        {
          id: "so_6",
          status: "submission_pending",
          submissions: [{ state: "not_sent" }],
        },
      ],
    })
    let r = res()
    await POST(req(approve), r)
    expect(r.statusCode).toBe(200)
    expect(transition.mock.calls[0][0].path).toEqual(["cancelled"])
    // 404 (no supplier order) was covered by the default mock above too.
    r = res()
    await POST(req(approve), r)
    expect(r.statusCode).toBe(200)
  })
  it("approve refuses 409 supplier_orders_unreadable when the supplier orders cannot be read (fail closed)", async () => {
    get.mockResolvedValue(requested)
    getTrace.mockRejectedValueOnce(new Error("db down"))
    const r = res()
    await POST(req(approve), r)
    expect([r.statusCode, r.body.code]).toEqual([
      409,
      "supplier_orders_unreadable",
    ])
    expect(authorize).not.toHaveBeenCalled()
    expect(transition).not.toHaveBeenCalled()
  })
  it("approve of a paid order with unrefunded capture is 409 refund_required before governance", async () => {
    get.mockResolvedValue(requested)
    check.mockResolvedValue({
      ok: false,
      code: "refund_required",
      exception_id: "exc_1",
    })
    const r = res()
    await POST(req(approve), r)
    expect([r.statusCode, r.body.code, r.body.exception_id]).toEqual([
      409,
      "refund_required",
      "exc_1",
    ])
    expect(authorize).not.toHaveBeenCalled()
    expect(transition).not.toHaveBeenCalled()
  })
  it("approve asks governance order.cancel: require_approval, deny and an outage all refuse", async () => {
    get.mockResolvedValue(requested)
    authorize.mockResolvedValueOnce({
      decision: "require_approval",
      policy_version: "v",
      reasons: ["level_3"],
      approval_request_id: "apr_1",
    })
    let r = res()
    await POST(req(approve), r)
    expect([r.statusCode, r.body.code, r.body.approval_request_id]).toEqual([
      403,
      "approval_required",
      "apr_1",
    ])
    authorize.mockResolvedValueOnce({
      decision: "deny",
      policy_version: "v",
      reasons: ["x"],
    })
    r = res()
    await POST(req(approve), r)
    expect([r.statusCode, r.body.code]).toEqual([403, "governance_denied"])
    authorize.mockRejectedValueOnce(new Error("down"))
    r = res()
    await POST(req(approve), r)
    expect([r.statusCode, r.body.code]).toEqual([403, "governance_denied"])
    expect(transition).not.toHaveBeenCalled()
    r = res()
    await POST(req({ ...approve, approval_id: "apr_1" }), r)
    expect(r.statusCode).toBe(200)
    expect(authorize.mock.calls[3][0]).toMatchObject({
      action: "order.cancel",
      approval_id: "apr_1",
      resource: { type: "order", id: "ord_1" },
    })
  })
  it("decline skips the payment check and governance", async () => {
    get.mockResolvedValue(requested)
    await POST(req(ok), res())
    expect(check).not.toHaveBeenCalled()
    expect(authorize).not.toHaveBeenCalled()
  })
  it("runs under the order money lock and its cart key", async () => {
    get.mockResolvedValue(requested)
    await POST(req(approve), res())
    expect(lockKeys).toEqual(["ac:order-money:ord_1", "cart_1"])
  })
  it("approve with a capture arriving mid-way is refused (IR-W2-70)", async () => {
    get.mockResolvedValue(requested)
    let captured = false
    check.mockImplementation(async () =>
      captured
        ? { ok: false, code: "refund_required", exception_id: "exc_2" }
        : { ok: true }
    )
    // A Stripe webhook holds the cart key (processPaymentWorkflow) and
    // captures; the approval waits for it, then sees the capture.
    const releaseWebhook = hold("cart_1")
    const r = res()
    const approving = POST(req(approve), r)
    await new Promise((x) => setTimeout(x, 10))
    expect(check).not.toHaveBeenCalled()
    captured = true
    await releaseWebhook()
    await approving
    expect([r.statusCode, r.body.code]).toEqual([409, "refund_required"])
    expect(transition).not.toHaveBeenCalled()
  })
  it("approve of an authorised but uncaptured payment is 409 payment_authorized", async () => {
    get.mockResolvedValue(requested)
    payments = [
      { id: "pay_0", captured_at: null, canceled_at: "2026-12-12T09:00:00Z" },
      { id: "pay_1", captured_at: null, canceled_at: null },
    ]
    const r = res()
    await POST(req(approve), r)
    expect([r.statusCode, r.body.code]).toEqual([409, "payment_authorized"])
    expect(authorize).not.toHaveBeenCalled()
    expect(transition).not.toHaveBeenCalled()
    payments = [null as never]
    const u = res()
    await POST(req(approve), u)
    expect([u.statusCode, u.body.code]).toEqual([409, "payment_authorized"])
    payments = [{ id: "pay_0", captured_at: null, canceled_at: "x" }]
    const ok2 = res()
    await POST(req(approve), ok2)
    expect(ok2.statusCode).toBe(200)
  })
  it("busy 409 order_busy, locking down 503, nothing changes", async () => {
    get.mockResolvedValue(requested)
    lockFault = (p) => {
      if (p === "before") throw new Error("Timed-out acquiring lock.")
    }
    let r = res()
    await POST(req(approve), r)
    expect([r.statusCode, r.body.code]).toEqual([409, "order_busy"])
    lockFault = (p) => {
      if (p === "before") throw new Error("redis down")
    }
    r = res()
    await POST(req(approve), r)
    expect([r.statusCode, r.body.code]).toEqual([503, "unavailable"])
    expect(transition).not.toHaveBeenCalled()
  })
  it("a lock-release failure after the transition still answers 200", async () => {
    get.mockResolvedValue(requested)
    lockFault = (p) => {
      if (p === "after") throw new Error("release failed")
    }
    const r = res()
    await POST(req(ok), r)
    expect(r.statusCode).toBe(200)
    expect(transition).toHaveBeenCalledTimes(1)
    expect(advanceOrder).toHaveBeenCalledTimes(1)
  })
  it("rethrows an uncoded error from inside the lock", async () => {
    get.mockRejectedValue(new Error("db"))
    await expect(POST(req(ok), res())).rejects.toThrow("db")
  })
})
