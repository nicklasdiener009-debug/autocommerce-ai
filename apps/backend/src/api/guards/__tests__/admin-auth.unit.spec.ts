import middlewares from "../../middlewares"
import {
  adminWriteAudit,
  moneyApiKeyIds,
  refuseApiKeyIdentityWrite,
  refuseApiKeyMoneyWrite,
} from "../admin-auth"

const resMock = () => {
  const res: any = { once: jest.fn(), on: jest.fn() }
  res.status = jest.fn(() => res)
  res.json = jest.fn(() => res)
  return res
}
const reqOf = (auth?: { actor_type: string; actor_id: string }, extra = {}) =>
  ({ auth_context: auth, method: "POST", ...extra }) as never

describe("B168-04 admin-auth guards", () => {
  afterEach(() => {
    delete process.env.ADMIN_MONEY_API_KEY_IDS
  })

  it("moneyApiKeyIds reads a trimmed comma list, empty by default", () => {
    expect(moneyApiKeyIds({})).toEqual(new Set())
    expect(
      moneyApiKeyIds({ ADMIN_MONEY_API_KEY_IDS: " apk_1, ,apk_2 " })
    ).toEqual(new Set(["apk_1", "apk_2"]))
  })

  it("refuses an API key on a money write with 403 api_key_not_allowed", () => {
    const res = resMock()
    const next = jest.fn()
    refuseApiKeyMoneyWrite(
      reqOf({ actor_type: "api-key", actor_id: "apk_1" }),
      res,
      next
    )
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: "api_key_not_allowed" })
    )
  })

  it("lets a named key, an admin user and an unauthenticated chain through", () => {
    process.env.ADMIN_MONEY_API_KEY_IDS = "apk_1"
    for (const auth of [
      { actor_type: "api-key", actor_id: "apk_1" },
      { actor_type: "user", actor_id: "user_1" },
      undefined,
    ]) {
      const res = resMock()
      const next = jest.fn()
      refuseApiKeyMoneyWrite(reqOf(auth), res, next)
      expect(next).toHaveBeenCalledTimes(1)
      expect(res.status).not.toHaveBeenCalled()
    }
  })

  it("adminWriteAudit skips /admin/ac/* (recorded by its own entry)", () => {
    const res = resMock()
    const next = jest.fn()
    adminWriteAudit(
      reqOf(undefined, { originalUrl: "/admin/ac/stores/x" }),
      res,
      next
    )
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.once).not.toHaveBeenCalled()
  })

  it("adminWriteAudit records a core write on finish", () => {
    const res = resMock()
    const next = jest.fn()
    adminWriteAudit(
      reqOf(
        { actor_type: "user", actor_id: "user_1" },
        { originalUrl: "/admin/orders/order_01ABCDEF/cancel" }
      ),
      res,
      next
    )
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.once).toHaveBeenCalledWith("finish", expect.any(Function))
  })

  it("refuses every API key on identity writes, even a named money key (IR-210 M1a)", () => {
    process.env.ADMIN_MONEY_API_KEY_IDS = "apk_1"
    const res = resMock()
    const next = jest.fn()
    refuseApiKeyIdentityWrite(
      reqOf({ actor_type: "api-key", actor_id: "apk_1" }),
      res,
      next
    )
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: "api_key_not_allowed" })
    )
    const ok = jest.fn()
    refuseApiKeyIdentityWrite(
      reqOf({ actor_type: "user", actor_id: "user_1" }),
      resMock(),
      ok
    )
    expect(ok).toHaveBeenCalledTimes(1)
  })

  it("wires the API-key refusals on identity, price and stock writes (IR-210 M1)", () => {
    const routes = (middlewares as any).routes as any[]
    const guarded = (fn: unknown) =>
      new Set(
        routes
          .filter((r) => (r.middlewares ?? []).includes(fn))
          .map((r) => r.matcher)
      )
    const identity = guarded(refuseApiKeyIdentityWrite)
    for (const m of [
      "/admin/invites",
      "/admin/invites/*",
      "/admin/users",
      "/admin/users/*",
      "/admin/api-keys",
      "/admin/api-keys/*",
    ])
      expect([m, identity.has(m)]).toEqual([m, true])
    const money = guarded(refuseApiKeyMoneyWrite)
    for (const m of [
      "/admin/orders/:id/*",
      "/admin/draft-orders",
      "/admin/draft-orders/*",
      "/admin/price-lists",
      "/admin/price-lists/*",
      "/admin/products",
      "/admin/products/*",
      "/admin/promotions",
      "/admin/promotions/*",
      "/admin/inventory-items",
      "/admin/inventory-items/*",
      "/admin/reservations",
      "/admin/reservations/*",
      "/admin/stock-locations",
      "/admin/stock-locations/*",
    ])
      expect([m, money.has(m)]).toEqual([m, true])
    // writes only: reads keep working for keys
    for (const r of routes.filter(
      (r) =>
        (r.middlewares ?? []).includes(refuseApiKeyIdentityWrite) ||
        (r.middlewares ?? []).includes(refuseApiKeyMoneyWrite)
    ))
      expect([...(r.method ?? r.methods)].sort()).toEqual(["DELETE", "POST"])
  })
})
