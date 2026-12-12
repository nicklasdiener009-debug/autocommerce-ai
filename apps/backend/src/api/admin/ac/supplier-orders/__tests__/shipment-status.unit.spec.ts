import { SupplierOrderModuleError } from "../../../../../modules/supplier-order/errors"
import { POST } from "../[id]/shipments/[shipment_id]/status/route"

const recordShipmentStatus = jest.fn()
const mod = { getSupplierOrder: jest.fn(), getTrace: jest.fn() }
jest.mock("../../../../../workflows/supplier-orders/flows", () => ({
  ...jest.requireActual("../../../../../workflows/supplier-orders/flows"),
  recordShipmentStatus: (...a: unknown[]) => recordShipmentStatus(...a),
}))
jest.mock("../../../../../workflows/supplier-orders/steps", () => ({
  supplierOrders: () => mod,
}))

const users = { listUsers: jest.fn() }
const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const body = { store_id: "store_1", status: "delivered" }
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: { id: "so_1", shipment_id: "sh_1" },
    body,
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: { resolve: (k: string) => (k === "user" ? users : undefined) },
    ...over,
  }) as any

beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
  mod.getSupplierOrder.mockResolvedValue({ order_id: "o_1" })
  mod.getTrace.mockResolvedValue({
    supplier_orders: [{ id: "so_1", shipments: [{ id: "sh_1" }] }],
  })
})

describe("POST supplier-orders/:id/shipments/:shipment_id/status", () => {
  it("API key and deleted user get 403 before anything is read", async () => {
    let r = res()
    await POST(
      req({ auth_context: { actor_type: "api-key", actor_id: "k" } }),
      r
    )
    expect(r.statusCode).toBe(403)
    users.listUsers.mockResolvedValue([])
    r = res()
    await POST(req(), r)
    expect(r.statusCode).toBe(403)
    expect(mod.getSupplierOrder).not.toHaveBeenCalled()
    expect(recordShipmentStatus).not.toHaveBeenCalled()
  })

  it("bad ids are 404 and the body is strict and store-scoped", async () => {
    for (const params of [
      { id: "a b", shipment_id: "sh_1" },
      { id: "so_1", shipment_id: "a b" },
    ]) {
      const r = res()
      await POST(req({ params }), r)
      expect(r.statusCode).toBe(404)
    }
    for (const b of [
      { status: "delivered" },
      { ...body, status: "teleported" },
      { ...body, extra: 1 },
      { ...body, raw_code: "UPPER" },
    ]) {
      const r = res()
      await POST(req({ body: b }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(recordShipmentStatus).not.toHaveBeenCalled()
  })

  it("a shipment of another supplier order is 404 and never updated", async () => {
    mod.getTrace.mockResolvedValue({
      supplier_orders: [
        { id: "so_1", shipments: [{ id: "sh_other" }] },
        { id: "so_2", shipments: [{ id: "sh_1" }] },
      ],
    })
    const r = res()
    await POST(req(), r)
    expect(r.statusCode).toBe(404)
    expect(r.body.message).toBe("shipment not found")
    expect(recordShipmentStatus).not.toHaveBeenCalled()
  })

  it("the supplier order is looked up in the named store", async () => {
    recordShipmentStatus.mockResolvedValue({
      shipment: {},
      applied: true,
      duplicate: false,
    })
    await POST(req(), res())
    expect(mod.getSupplierOrder).toHaveBeenCalledWith("so_1", "store_1")
    expect(mod.getTrace).toHaveBeenCalledWith("o_1", "store_1")
  })

  it("records an admin-sourced status with defaults and the verified actor", async () => {
    recordShipmentStatus.mockResolvedValue({
      shipment: { id: "sh_1" },
      applied: true,
      duplicate: false,
      internal: "x",
    })
    const r = res()
    await POST(req(), r)
    expect(r.body).toEqual({
      shipment: { id: "sh_1" },
      applied: true,
      duplicate: false,
    })
    const arg = recordShipmentStatus.mock.calls[0][1]
    expect(arg).toMatchObject({
      store_id: "store_1",
      shipment_id: "sh_1",
      status: "delivered",
      source: "admin",
      raw_code: null,
      estimated_delivery: null,
      actor: { type: "admin", id: "user_1" },
    })
    expect(Number.isNaN(Date.parse(arg.observed_at))).toBe(false)
  })

  it("keeps a given observation time; a disallowed transition is 409", async () => {
    recordShipmentStatus.mockResolvedValueOnce({
      shipment: {},
      applied: false,
      duplicate: true,
    })
    let r = res()
    await POST(
      req({
        body: {
          ...body,
          observed_at: "2026-12-12T08:00:00Z",
          raw_code: "dlv_1",
          estimated_delivery: "2026-12-13",
        },
      }),
      r
    )
    expect(recordShipmentStatus.mock.calls[0][1]).toMatchObject({
      observed_at: "2026-12-12T08:00:00Z",
      raw_code: "dlv_1",
      estimated_delivery: "2026-12-13",
    })
    expect(r.body.duplicate).toBe(true)
    recordShipmentStatus.mockRejectedValueOnce(
      new SupplierOrderModuleError("invalid_transition", 409)
    )
    r = res()
    await POST(req(), r)
    expect(r.statusCode).toBe(409)
    recordShipmentStatus.mockRejectedValueOnce(new Error("db"))
    await expect(POST(req(), res())).rejects.toThrow("db")
  })
})
