import { Modules } from "@medusajs/framework/utils"
import {
  listQuery,
  parse,
  requireStore,
  requireUser,
  routeId,
  sendBody,
  sendError,
} from "../shared"
import { OrderOpsError } from "../../../../../modules/order-ops/errors"

const mkRes = () => {
  const res: any = { statusCode: 200, body: undefined }
  res.status = (s: number) => ((res.statusCode = s), res)
  res.json = (b: unknown) => ((res.body = b), res)
  return res
}
const reqWith = (
  auth: any,
  users: any[] = [{ id: "user_1" }],
  ch: any[] = []
) =>
  ({
    auth_context: auth,
    params: { order_id: "o_1" },
    scope: {
      resolve: (k: string) =>
        k === Modules.USER
          ? { listUsers: async () => users }
          : { listSalesChannels: async () => ch },
    },
  }) as any

describe("order-ops admin shared helpers", () => {
  it("requireUser returns an admin actor only for an existing user", async () => {
    const ok = await requireUser(
      reqWith({ actor_type: "user", actor_id: "user_1" }),
      mkRes()
    )
    expect(ok).toEqual({ type: "admin", id: "user_1" })
    for (const [auth, users] of [
      [{ actor_type: "api-key", actor_id: "k" }, [{ id: "k" }]],
      [{ actor_type: "user", actor_id: "user_1" }, []],
      [{ actor_type: "user", actor_id: "../x" }, [{ id: "x" }]],
      [{ actor_type: "user" }, [{ id: "x" }]],
      [undefined, [{ id: "x" }]],
    ] as const) {
      const res = mkRes()
      expect(
        await requireUser(reqWith(auth, users as any), res)
      ).toBeUndefined()
      expect(res.statusCode).toBe(403)
    }
  })

  it("requireStore answers 404 store_not_found for an unknown store", async () => {
    const res = mkRes()
    expect(await requireStore(reqWith(null, [], []), res, "sc_x")).toBe(false)
    expect(res.statusCode).toBe(404)
    expect(res.body.code).toBe("store_not_found")
    expect(
      await requireStore(reqWith(null, [], [{ id: "sc_1" }]), mkRes(), "sc_1")
    ).toBe(true)
  })

  it("routeId and parse reject bad input", () => {
    const r = mkRes()
    expect(
      routeId({ params: { order_id: "a/b" } } as any, r, "order_id")
    ).toBeUndefined()
    expect(r.statusCode).toBe(404)
    expect(routeId({ params: {} } as any, mkRes(), "order_id")).toBeUndefined()
    const p = mkRes()
    expect(parse(sendBody, { store_id: "s", extra: 1 }, p)).toBeUndefined()
    expect(p.statusCode).toBe(400)
    expect(p.body.code).toBe("invalid_request")
  })

  it("listQuery bounds paging and defaults", () => {
    expect(listQuery.parse({ store_id: "s" })).toMatchObject({
      limit: 50,
      offset: 0,
    })
    expect(listQuery.safeParse({ store_id: "s", limit: "101" }).success).toBe(
      false
    )
    expect(listQuery.safeParse({ store_id: "s", limit: "0" }).success).toBe(
      false
    )
    expect(listQuery.safeParse({ store_id: "s", status: "nope" }).success).toBe(
      false
    )
  })

  it("sendError maps OrderOpsError (incl. 423) and rethrows others", () => {
    const r = mkRes()
    sendError(r, new OrderOpsError("locked", 423, "busy"))
    expect(r.statusCode).toBe(423)
    expect(r.body).toEqual({ code: "locked", message: "busy" })
    expect(() => sendError(mkRes(), new Error("x"))).toThrow("x")
  })
})
