import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { POST } from "../[order_id]/advance/route"

/** POST /admin/ac/order-ops/:order_id/advance records who pressed it (IR-W2-96 L1). */

const get = jest.fn()
const advanceOrder = jest.fn()
jest.mock("../../../../../workflows/order-ops/deps", () => ({
  orderOpsDeps: () => ({ store: { get } }),
}))
jest.mock("../../../../../workflows/order-ops/flows", () => ({
  advanceOrder: (...a: unknown[]) => advanceOrder(...a),
}))

const info = jest.fn()
const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (c: number) => ((r.statusCode = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (opts: { user?: boolean } = {}) =>
  ({
    params: { order_id: "ord_1" },
    body: { store_id: "sc_a" },
    auth_context:
      opts.user === false ? undefined : { actor_type: "user", actor_id: "u_1" },
    scope: {
      resolve: (k: string) =>
        k === ContainerRegistrationKeys.LOGGER
          ? { info }
          : k === Modules.SALES_CHANNEL
            ? { listSalesChannels: async () => [{ id: "sc_a" }] }
            : { listUsers: async () => [{ id: "u_1" }] },
    },
  }) as never

beforeEach(() => {
  jest.clearAllMocks()
  get.mockResolvedValue({ status: "routed" })
  advanceOrder.mockResolvedValue({ status: "advanced", reason: "advanced" })
})

describe("POST /admin/ac/order-ops/:order_id/advance", () => {
  it("logs the admin actor, store and order, then advances", async () => {
    const r = res()
    await POST(req(), r)
    expect(r.statusCode).toBe(200)
    expect(info).toHaveBeenCalledTimes(1)
    const line = info.mock.calls[0][0] as string
    expect(line).toContain("advanced_by_admin")
    expect(line).toContain("actor_id=u_1")
    expect(line).toContain("order_id=ord_1")
    expect(line).toContain("store_id=sc_a")
    expect(advanceOrder).toHaveBeenCalledTimes(1)
  })

  it("without an admin user: 403, nothing logged or advanced", async () => {
    const r = res()
    await POST(req({ user: false }), r)
    expect(r.statusCode).toBe(403)
    expect(info).not.toHaveBeenCalled()
    expect(advanceOrder).not.toHaveBeenCalled()
  })
})
