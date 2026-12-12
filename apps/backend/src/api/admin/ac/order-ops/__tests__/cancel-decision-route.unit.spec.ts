import { OrderOpsError } from "../../../../../modules/order-ops/errors"
import { POST } from "../[order_id]/cancel-decision/route"

const transition = jest.fn()
const get = jest.fn()
const advanceOrder = jest.fn()
jest.mock("../../../../../workflows/order-ops/deps", () => ({
  orderOpsDeps: () => ({ store: { get, transition } }),
}))
jest.mock("../../../../../workflows/order-ops/flows", () => ({
  advanceOrder: (...a: unknown[]) => advanceOrder(...a),
}))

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
        k === "sales_channel"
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
  transition.mockResolvedValue({})
  advanceOrder.mockResolvedValue({ reason: "advanced" })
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
})
