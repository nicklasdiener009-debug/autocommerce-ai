/**
 * Admin refund action route and the post-purchase route helpers: admin-user
 * only, store scoping, strict bodies, error mapping without leaking details.
 */
const executeRefund = jest.fn()
const reconcileRefund = jest.fn()
const cancelRefund = jest.fn()
const retryRefund = jest.fn()
jest.mock("../../../../../workflows/post-purchase/flows", () => ({
  executeRefund: (...a: unknown[]) => executeRefund(...a),
  reconcileRefund: (...a: unknown[]) => reconcileRefund(...a),
  cancelRefund: (...a: unknown[]) => cancelRefund(...a),
  retryRefund: (...a: unknown[]) => retryRefund(...a),
}))

import { Modules } from "@medusajs/framework/utils"
import { POST } from "../refunds/[id]/[action]/route"
import {
  parse,
  refundActionBody,
  refundCreateBody,
  routeId,
  sendError,
  returnTransitionBody,
} from "../shared"
import { PostPurchaseError } from "../../../../../lib/post-purchase/errors"

function mkRes() {
  const res: any = { statusCode: 200, body: undefined }
  res.status = (s: number) => ((res.statusCode = s), res)
  res.json = (b: unknown) => ((res.body = b), res)
  return res
}
function mkReq(o: {
  action?: string
  id?: string
  body?: unknown
  actor?: { actor_type: string; actor_id: string } | null
  user?: boolean
  channel?: boolean
}) {
  return {
    params: { id: o.id ?? "refund_1", action: o.action ?? "execute" },
    body: o.body ?? { store_id: "sc_1" },
    auth_context:
      o.actor === null
        ? undefined
        : (o.actor ?? { actor_type: "user", actor_id: "user_1" }),
    scope: {
      resolve: (k: string) =>
        k === Modules.USER
          ? {
              listUsers: async () =>
                o.user === false ? [] : [{ id: "user_1" }],
            }
          : {
              listSalesChannels: async () =>
                o.channel === false ? [] : [{ id: "sc_1" }],
            },
    },
  } as any
}

beforeEach(() => {
  jest.clearAllMocks()
  for (const f of [executeRefund, reconcileRefund, retryRefund])
    f.mockResolvedValue({ ok: true })
  cancelRefund.mockResolvedValue({ id: "refund_1", status: "cancelled" })
})

describe("POST refunds/:id/:action", () => {
  it.each([
    ["api key actor", { actor: { actor_type: "api-key", actor_id: "apk_1" } }],
    ["no auth context", { actor: null }],
    ["unknown user", { user: false }],
  ])("403 for %s and no workflow runs", async (_n, o) => {
    const res = mkRes()
    await POST(mkReq(o as any), res)
    expect(res.statusCode).toBe(403)
    expect(res.body.code).toBe("forbidden")
    for (const f of [executeRefund, reconcileRefund, cancelRefund, retryRefund])
      expect(f).not.toHaveBeenCalled()
  })

  it("404 for a malformed refund id or unknown action", async () => {
    const a = mkRes()
    await POST(mkReq({ id: "bad id!" }), a)
    expect(a.statusCode).toBe(404)
    const b = mkRes()
    await POST(mkReq({ action: "delete" }), b)
    expect(b.statusCode).toBe(404)
    expect(executeRefund).not.toHaveBeenCalled()
  })

  it("400 on unknown body keys and 404 for an unknown store", async () => {
    const a = mkRes()
    await POST(mkReq({ body: { store_id: "sc_1", amount_minor: 1 } }), a)
    expect(a.statusCode).toBe(400)
    const b = mkRes()
    await POST(mkReq({ channel: false }), b)
    expect(b.statusCode).toBe(404)
    expect(b.body.code).toBe("store_not_found")
    expect(executeRefund).not.toHaveBeenCalled()
  })

  it("execute passes the admin as actor and the approval id", async () => {
    const res = mkRes()
    await POST(
      mkReq({ body: { store_id: "sc_1", approval_id: "appr_1" } }),
      res
    )
    expect(executeRefund).toHaveBeenCalledWith(expect.anything(), {
      refund_request_id: "refund_1",
      store_id: "sc_1",
      actor: { type: "admin", id: "user_1" },
      approval_id: "appr_1",
    })
    expect(res.body).toEqual({ ok: true })
  })

  it("reconcile never passes an approval; cancel defaults the reason; retry passes approval", async () => {
    await POST(mkReq({ action: "reconcile" }), mkRes())
    expect(reconcileRefund.mock.calls[0][1]).not.toHaveProperty("approval_id")
    const c = mkRes()
    await POST(mkReq({ action: "cancel" }), c)
    expect(cancelRefund.mock.calls[0][1].reason_code).toBe("admin_cancelled")
    expect(c.body).toEqual({ refund: { id: "refund_1", status: "cancelled" } })
    await POST(
      mkReq({
        action: "cancel",
        body: { store_id: "sc_1", reason_code: "duplicate" },
      }),
      mkRes()
    )
    expect(cancelRefund.mock.calls[1][1].reason_code).toBe("duplicate")
    await POST(
      mkReq({ action: "retry", body: { store_id: "sc_1", approval_id: "a2" } }),
      mkRes()
    )
    expect(retryRefund.mock.calls[0][1].approval_id).toBe("a2")
  })

  it("maps a coded refusal to its status and safe details only", async () => {
    executeRefund.mockRejectedValue(
      new PostPurchaseError("approval_required", 403, "needs approval", {
        approval_request_id: "ar_1",
        capacity_minor: 500,
        card_number: "4242",
      })
    )
    const res = mkRes()
    await POST(mkReq({}), res)
    expect(res.statusCode).toBe(403)
    expect(res.body).toEqual({
      code: "approval_required",
      message: "needs approval",
      approval_request_id: "ar_1",
      capacity_minor: 500,
    })
  })

  it("rethrows an unexpected error so it becomes a 500", async () => {
    reconcileRefund.mockRejectedValue(new Error("boom"))
    await expect(POST(mkReq({ action: "reconcile" }), mkRes())).rejects.toThrow(
      "boom"
    )
  })
})

describe("post-purchase shared helpers", () => {
  it("sendError maps plain objects only with a snake_case code and known status", () => {
    const r = mkRes()
    sendError(r, { code: "refund_failed", status: 409, message: "x" })
    expect(r.statusCode).toBe(409)
    expect(() =>
      sendError(mkRes(), { code: "Bad Code", status: 409 })
    ).toThrow()
    expect(() => sendError(mkRes(), { code: "ok_code", status: 500 })).toThrow()
    expect(() => sendError(mkRes(), null)).toThrow()
  })

  it("parse returns the first issue, truncated, as 400", () => {
    const r = mkRes()
    expect(parse(refundActionBody, { store_id: "x y" }, r)).toBeUndefined()
    expect(r.statusCode).toBe(400)
    expect(r.body.message.startsWith("store_id")).toBe(true)
    expect(parse(refundActionBody, undefined, mkRes())).toBeUndefined()
  })

  it("routeId rejects traversal-like ids", () => {
    const r = mkRes()
    expect(
      routeId({ params: { id: "../x" } } as any, r, "id", "refund")
    ).toBeUndefined()
    expect(r.statusCode).toBe(404)
  })

  it("refundCreateBody enforces positive safe integer minor units and lowercase currency", () => {
    const ok = {
      store_id: "sc_1",
      order_id: "o_1",
      amount_minor: 100,
      currency: "eur",
      reason_code: "customer_return",
      idempotency_key: "idem-key-1",
    }
    const base = refundCreateBody.safeParse(ok)
    const bad = (p: object) =>
      refundCreateBody.safeParse({ ...ok, ...p }).success
    expect(base.success).toBe(true)
    expect(bad({ amount_minor: 0 })).toBe(false)
    expect(bad({ amount_minor: -5 })).toBe(false)
    expect(bad({ amount_minor: 1.5 })).toBe(false)
    expect(bad({ amount_minor: Number.MAX_SAFE_INTEGER + 2 })).toBe(false)
    expect(bad({ currency: "EUR" })).toBe(false)
    expect(bad({ idempotency_key: "short" })).toBe(false)
  })

  it("returnTransitionBody only allows the listed targets", () => {
    const t = (to: string) =>
      returnTransitionBody.safeParse({
        store_id: "sc_1",
        to,
        reason_code: "ok_code",
      }).success
    expect(t("received")).toBe(true)
    expect(t("refunded")).toBe(false)
  })
})
