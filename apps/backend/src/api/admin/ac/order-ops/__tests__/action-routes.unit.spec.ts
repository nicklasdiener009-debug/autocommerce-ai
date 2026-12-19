import { OrderOpsError } from "../../../../../modules/order-ops/errors"
import { POST as advance } from "../[order_id]/advance/route"
import { POST as resume } from "../[order_id]/resume/route"
import { POST as sendNoticeRoute } from "../notices/[id]/send/route"

const store = {
  get: jest.fn(),
  transition: jest.fn(),
  requeueNotice: jest.fn(),
  getNotice: jest.fn(),
}
const log = jest.fn()
const advanceOrder = jest.fn()
const sendNotice = jest.fn()
jest.mock("../../../../../workflows/order-ops/deps", () => ({
  orderOpsDeps: () => ({ store, log }),
}))
jest.mock("../../../../../workflows/order-ops/flows", () => ({
  advanceOrder: (...a: unknown[]) => advanceOrder(...a),
}))
jest.mock("../../../../../workflows/order-ops/notices", () => ({
  sendNotice: (...a: unknown[]) => sendNotice(...a),
}))

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (c: number) => ((r.statusCode = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (
  body: unknown,
  opts: { user?: boolean; store?: boolean; params?: Record<string, string> } = {}
) =>
  ({
    params: opts.params ?? { order_id: "ord_1", id: "ntc_1" },
    body,
    auth_context:
      opts.user === false ? undefined : { actor_type: "user", actor_id: "u_1" },
    scope: {
      resolve: (k: string) =>
        k === "user"
          ? { listUsers: async () => [{ id: "u_1" }] }
          : {
              listSalesChannels: async () =>
                opts.store === false ? [] : [{ id: "sc_1" }],
            },
    },
  }) as any

beforeEach(() => jest.resetAllMocks())

describe.each([
  ["advance", advance],
  ["resume", resume],
  ["notice send", sendNoticeRoute],
] as const)("%s route guards", (_n, handler) => {
  it("403 without a signed-in admin, touching nothing", async () => {
    const r = res()
    await handler(req({ store_id: "sc_1" }, { user: false }), r)
    expect(r.statusCode).toBe(403)
    expect(r.body.code).toBe("forbidden")
    expect(store.get).not.toHaveBeenCalled()
    expect(store.requeueNotice).not.toHaveBeenCalled()
  })
  it("404 for a malformed path id", async () => {
    const r = res()
    await handler(
      req({ store_id: "sc_1" }, { params: { order_id: "../x", id: "a b" } }),
      r
    )
    expect(r.statusCode).toBe(404)
  })
  it("400 for an unknown body key (strict)", async () => {
    const r = res()
    await handler(req({ store_id: "sc_1", extra: 1 }), r)
    expect(r.statusCode).toBe(400)
    expect(r.body.code).toBe("invalid_request")
  })
  it("404 store_not_found for an unknown store, no order read", async () => {
    const r = res()
    await handler(req({ store_id: "sc_x" }, { store: false }), r)
    expect(r.statusCode).toBe(404)
    expect(r.body.code).toBe("store_not_found")
    expect(store.get).not.toHaveBeenCalled()
    expect(store.requeueNotice).not.toHaveBeenCalled()
  })
})

describe("advance", () => {
  it("returns the order and reason; reads the row for the given store", async () => {
    store.get.mockResolvedValue({ status: "paid" })
    advanceOrder.mockResolvedValue({ status: "ok", reason: "r" })
    const r = res()
    await advance(req({ store_id: "sc_1" }), r)
    expect(store.get).toHaveBeenCalledWith("ord_1", "sc_1")
    expect(r.body).toEqual({ order_ops: { status: "paid" }, reason: "r" })
  })
  it("409 busy while another worker holds the order", async () => {
    store.get.mockResolvedValue({})
    advanceOrder.mockResolvedValue({ status: "busy" })
    const r = res()
    await advance(req({ store_id: "sc_1" }), r)
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe("busy")
  })
  it("maps a coded error to its status; rethrows others", async () => {
    store.get.mockRejectedValueOnce(
      new OrderOpsError("not_found", 404, "no such order")
    )
    const r = res()
    await advance(req({ store_id: "sc_1" }), r)
    expect(r.statusCode).toBe(404)
    expect(r.body.code).toBe("not_found")
    store.get.mockRejectedValueOnce(new Error("db down"))
    await expect(advance(req({ store_id: "sc_1" }), res())).rejects.toThrow(
      "db down"
    )
  })
})

describe("resume", () => {
  it.each(["paid", "shipped", "delivered"])(
    "409 invalid_state for %s, no transition",
    async (status) => {
      store.get.mockResolvedValue({ status, recorded_status: "paid" })
      const r = res()
      await resume(req({ store_id: "sc_1" }), r)
      expect(r.statusCode).toBe(409)
      expect(r.body.code).toBe("invalid_state")
      expect(store.transition).not.toHaveBeenCalled()
    }
  )
  it("409 when resumable but no recorded state to return to", async () => {
    store.get.mockResolvedValue({ status: "blocked_by_policy" })
    const r = res()
    await resume(req({ store_id: "sc_1" }), r)
    expect(r.statusCode).toBe(409)
    expect(store.transition).not.toHaveBeenCalled()
  })
  it.each(["blocked_by_policy", "manual_intervention"])(
    "returns %s order to its recorded state as the admin",
    async (status) => {
      store.get
        .mockResolvedValueOnce({ status, recorded_status: "supplier_ordered" })
        .mockResolvedValueOnce({ status: "supplier_ordered" })
      advanceOrder.mockResolvedValue({ reason: "go" })
      const r = res()
      await resume(req({ store_id: "sc_1" }), r)
      expect(store.transition).toHaveBeenCalledWith({
        order_id: "ord_1",
        store_id: "sc_1",
        expected_from: status,
        path: ["supplier_ordered"],
        actor: { type: "admin", id: "u_1" },
        reason_code: "resumed_by_admin",
      })
      expect(r.body.reason).toBe("go")
    }
  )
})

describe("notice send", () => {
  it("requeues as the admin, logs ids only, then attempts one send", async () => {
    sendNotice.mockResolvedValue("sent")
    store.getNotice.mockResolvedValue({ id: "ntc_1" })
    const r = res()
    await sendNoticeRoute(req({ store_id: "sc_1", approval_id: "ap_1" }), r)
    const actor = { type: "admin", id: "u_1" }
    expect(store.requeueNotice).toHaveBeenCalledWith({
      notice_id: "ntc_1",
      store_id: "sc_1",
      actor,
    })
    expect(sendNotice).toHaveBeenCalledWith(expect.anything(), "ntc_1", {
      approval_id: "ap_1",
      actor,
    })
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/@/)
    expect(r.body).toEqual({ result: "sent", notice: { id: "ntc_1" } })
  })
  it("never sends when requeue refuses (sent/uncertain notice -> 409)", async () => {
    store.requeueNotice.mockRejectedValue(
      new OrderOpsError("invalid_state", 409, "already sent")
    )
    const r = res()
    await sendNoticeRoute(req({ store_id: "sc_1" }), r)
    expect(r.statusCode).toBe(409)
    expect(sendNotice).not.toHaveBeenCalled()
  })
})
