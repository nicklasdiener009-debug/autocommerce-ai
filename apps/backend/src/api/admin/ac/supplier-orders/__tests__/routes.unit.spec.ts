import { SupplierOrderModuleError } from "../../../../../modules/supplier-order/errors"
import {
  sendError,
  shipmentBody,
  shipmentStatusBody,
  listQuery,
} from "../shared"
import { GET as list, POST as create } from "../route"
import { GET as getOne } from "../[id]/route"
import { POST as submit } from "../[id]/submit/route"
import { POST as reconcile } from "../[id]/reconcile/route"
import { POST as reset } from "../[id]/reset/route"
import { POST as sync } from "../[id]/sync/route"
import { POST as shipments } from "../[id]/shipments/route"
import { GET as trace } from "../orders/[order_id]/trace/route"

const { SupplierOrderFlowError } = jest.requireActual(
  "../../../../../workflows/supplier-orders/flows"
)
const flows = {
  createSupplierOrdersForOrder: jest.fn(),
  submitSupplierOrder: jest.fn(),
  reconcileSupplierOrder: jest.fn(),
  syncShipmentsFromSupplier: jest.fn(),
  recordShipment: jest.fn(),
}
const module_ = {
  listScoped: jest.fn(),
  getSupplierOrder: jest.fn(),
  resetBlocked: jest.fn(),
  getTrace: jest.fn(),
}
jest.mock("../../../../../workflows/supplier-orders/flows", () => ({
  ...jest.requireActual("../../../../../workflows/supplier-orders/flows"),
  createSupplierOrdersForOrder: (...a: unknown[]) =>
    flows.createSupplierOrdersForOrder(...a),
  submitSupplierOrder: (...a: unknown[]) => flows.submitSupplierOrder(...a),
  reconcileSupplierOrder: (...a: unknown[]) =>
    flows.reconcileSupplierOrder(...a),
  syncShipmentsFromSupplier: (...a: unknown[]) =>
    flows.syncShipmentsFromSupplier(...a),
  recordShipment: (...a: unknown[]) => flows.recordShipment(...a),
}))
jest.mock("../../../../../workflows/supplier-orders/steps", () => ({
  supplierOrders: () => module_,
}))

const users = { listUsers: jest.fn() }
const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: { id: "so_1" },
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: { resolve: (k: string) => (k === "user" ? users : undefined) },
    ...over,
  }) as any
const apiKey = { actor_type: "api-key", actor_id: "apk_1" }
const admin = { type: "admin", id: "user_1" }
const store = { store_id: "store_1" }

beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
})

describe("sendError", () => {
  it("flow errors carry details, module errors do not, routing input is 409", () => {
    let r = res()
    sendError(
      r,
      new SupplierOrderFlowError("governance_denied", 403, "no", {
        reasons: ["cap"],
      })
    )
    expect(r.statusCode).toBe(403)
    expect(r.body).toEqual({
      code: "governance_denied",
      message: "no",
      reasons: ["cap"],
    })
    r = res()
    sendError(r, new SupplierOrderModuleError("not_found", 404))
    expect(r.body).toEqual({ code: "not_found", message: "not_found" })
    r = res()
    sendError(
      r,
      Object.assign(new Error("secret"), { code: "invalid_routing_input" })
    )
    expect(r.statusCode).toBe(409)
    expect(JSON.stringify(r.body)).not.toContain("secret")
    expect(() => sendError(res(), new Error("boom"))).toThrow("boom")
  })
})

describe("schemas", () => {
  const ship = {
    store_id: "s",
    idempotency_key: "key-1",
    items: [{ supplier_order_item_id: "i1", quantity: 1 }],
  }
  it("shipment body: defaults status, limits items, tracking number and carrier charset", () => {
    expect(shipmentBody.parse(ship).status).toBe("pending")
    const bad = [
      { ...ship, items: [] },
      { ...ship, items: Array(201).fill(ship.items[0]) },
      { ...ship, items: [{ ...ship.items[0], quantity: 0 }] },
      { ...ship, idempotency_key: "-lead" },
      { ...ship, idempotency_key: "x".repeat(101) },
      { ...ship, tracking_number: "ab" },
      { ...ship, tracking_number: "has space" },
      { ...ship, carrier_code: "UPPER" },
      { ...ship, status: "teleported" },
      { ...ship, observed_at: "not a date" },
      { ...ship, tracking_url: "x".repeat(2049) },
      { ...ship, stray: 1 },
    ]
    for (const b of bad) expect(shipmentBody.safeParse(b).success).toBe(false)
  })
  it("status body and list query", () => {
    expect(
      shipmentStatusBody.safeParse({ store_id: "s", status: "delivered" })
        .success
    ).toBe(true)
    expect(
      shipmentStatusBody.safeParse({ store_id: "s", status: "x" }).success
    ).toBe(false)
    expect(listQuery.safeParse({ store_id: "s", limit: "101" }).success).toBe(
      false
    )
    expect(listQuery.safeParse({ limit: "5" }).success).toBe(false)
    expect(listQuery.parse({ store_id: "s" })).toMatchObject({
      limit: 50,
      offset: 0,
    })
  })
})

describe("reads need a store and are store-scoped", () => {
  it("list requires store_id, splits paging from the filter", async () => {
    let r = res()
    await list(req({ query: {} }), r)
    expect(r.statusCode).toBe(400)
    module_.listScoped.mockResolvedValue({ supplier_orders: [], count: 0 })
    r = res()
    await list(
      req({ query: { store_id: "store_1", status: "draft", limit: "10" } }),
      r
    )
    expect(module_.listScoped).toHaveBeenCalledWith(
      { store_id: "store_1", status: "draft" },
      { limit: 10, offset: 0 }
    )
    expect(r.body).toMatchObject({ limit: 10, offset: 0 })
  })

  it("get and trace: bad ids 404, missing store_id 400, store passed to the module", async () => {
    let r = res()
    await getOne(req({ params: { id: "a b" }, query: store }), r)
    expect(r.statusCode).toBe(404)
    r = res()
    await getOne(req({ query: {} }), r)
    expect(r.statusCode).toBe(400)
    module_.getSupplierOrder.mockResolvedValue({ id: "so_1" })
    r = res()
    await getOne(req({ query: store }), r)
    expect(module_.getSupplierOrder).toHaveBeenCalledWith("so_1", "store_1")
    module_.getSupplierOrder.mockRejectedValueOnce(
      new SupplierOrderModuleError("supplier_order_not_found", 404)
    )
    r = res()
    await getOne(req({ query: store }), r)
    expect(r.statusCode).toBe(404)
    module_.getTrace.mockResolvedValue({ t: 1 })
    r = res()
    await trace(req({ params: { order_id: "o_1" }, query: store }), r)
    expect(module_.getTrace).toHaveBeenCalledWith("o_1", "store_1")
    r = res()
    await trace(req({ params: { order_id: "a/b" }, query: store }), r)
    expect(r.statusCode).toBe(404)
  })
})

describe("acting routes need a signed-in admin user (API key, anonymous, deleted user: 403)", () => {
  const cases: [
    string,
    any,
    Record<string, unknown>,
    Record<string, unknown>,
  ][] = [
    ["create", create, {}, { ...store, order_id: "o_1" }],
    ["submit", submit, {}, store],
    ["reconcile", reconcile, {}, store],
    ["reset", reset, {}, store],
    ["sync", sync, {}, store],
    [
      "shipments",
      shipments,
      {},
      {
        ...store,
        idempotency_key: "k-1",
        items: [{ supplier_order_item_id: "i", quantity: 1 }],
      },
    ],
  ]
  it.each(cases)("%s", async (_n, route, params, body) => {
    for (const auth_context of [apiKey, undefined]) {
      const r = res()
      await route(
        req({ params: { id: "so_1", ...params }, body, auth_context }),
        r
      )
      expect(r.statusCode).toBe(403)
    }
    users.listUsers.mockResolvedValue([])
    const r = res()
    await route(req({ body }), r)
    expect(r.statusCode).toBe(403)
    for (const f of [...Object.values(flows), module_.resetBlocked])
      expect(f).not.toHaveBeenCalled()
  })

  it.each(cases.slice(1))(
    "%s: bad id 404 and strict store body 400",
    async (_n, route, _p, body) => {
      let r = res()
      await route(req({ params: { id: "a b" }, body }), r)
      expect(r.statusCode).toBe(404)
      r = res()
      await route(req({ body: {} }), r)
      expect(r.statusCode).toBe(400)
      r = res()
      await route(req({ body: { ...body, stray: 1 } }), r)
      expect(r.statusCode).toBe(400)
    }
  )
})

describe("create", () => {
  it("201 with new orders, 200 when they already existed", async () => {
    flows.createSupplierOrdersForOrder.mockResolvedValueOnce({
      status: "ok",
      created: [{ id: "a" }],
    })
    let r = res()
    await create(req({ body: { ...store, order_id: "o_1" } }), r)
    expect(r.statusCode).toBe(201)
    expect(flows.createSupplierOrdersForOrder.mock.calls[0][1]).toEqual({
      ...store,
      order_id: "o_1",
      actor: admin,
    })
    flows.createSupplierOrdersForOrder.mockResolvedValueOnce({
      status: "ok",
      created: [],
    })
    r = res()
    await create(req({ body: { ...store, order_id: "o_1" } }), r)
    expect(r.statusCode).toBe(200)
  })

  it("blocked routing is 409 with the per-line reasons, never 2xx", async () => {
    flows.createSupplierOrdersForOrder.mockResolvedValue({
      status: "blocked",
      reasons: [{ line: "l1", reason: "no_supplier" }],
      created: [],
    })
    const r = res()
    await create(req({ body: { ...store, order_id: "o_1" } }), r)
    expect(r.statusCode).toBe(409)
    expect(r.body).toMatchObject({
      code: "routing_blocked",
      reasons: [{ line: "l1", reason: "no_supplier" }],
    })
  })

  it("an unpaid order surfaces payment_not_verified", async () => {
    flows.createSupplierOrdersForOrder.mockRejectedValue(
      new SupplierOrderFlowError("payment_not_verified", 409, "not paid")
    )
    const r = res()
    await create(req({ body: { ...store, order_id: "o_1" } }), r)
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe("payment_not_verified")
  })
})

describe("submit, reconcile, reset, sync", () => {
  it("submit forwards the approval id and verified actor; governance refusals keep reasons", async () => {
    flows.submitSupplierOrder.mockResolvedValueOnce({ outcome: "sent" })
    let r = res()
    await submit(req({ body: { ...store, approval_id: "apr_1" } }), r)
    expect(flows.submitSupplierOrder.mock.calls[0][1]).toEqual({
      supplier_order_id: "so_1",
      store_id: "store_1",
      approval_id: "apr_1",
      actor: admin,
    })
    expect(r.body).toEqual({ outcome: "sent" })
    flows.submitSupplierOrder.mockRejectedValueOnce(
      new SupplierOrderFlowError("approval_required", 403, "needs approval", {
        reasons: ["over_limit"],
      })
    )
    r = res()
    await submit(req({ body: store }), r)
    expect(r.statusCode).toBe(403)
    expect(r.body.reasons).toEqual(["over_limit"])
  })

  it("reconcile, reset and sync call exactly their own function", async () => {
    flows.reconcileSupplierOrder.mockResolvedValue({ r: 1 })
    let r = res()
    await reconcile(req({ body: store }), r)
    expect(flows.reconcileSupplierOrder.mock.calls[0][1]).toEqual({
      supplier_order_id: "so_1",
      store_id: "store_1",
      actor: admin,
    })
    module_.resetBlocked.mockResolvedValue({ id: "so_1", status: "draft" })
    r = res()
    await reset(req({ body: store }), r)
    expect(r.body).toEqual({ supplier_order: { id: "so_1", status: "draft" } })
    expect(module_.resetBlocked).toHaveBeenCalledWith({
      supplier_order_id: "so_1",
      store_id: "store_1",
      actor: admin,
    })
    flows.syncShipmentsFromSupplier.mockResolvedValue({ synced: 2 })
    r = res()
    await sync(req({ body: store }), r)
    expect(flows.syncShipmentsFromSupplier.mock.calls[0][1]).toEqual({
      supplier_order_id: "so_1",
      store_id: "store_1",
    })
    expect(r.body).toEqual({ synced: 2 })
  })

  it("state refusals map to their status; unexpected errors propagate", async () => {
    module_.resetBlocked.mockRejectedValueOnce(
      new SupplierOrderModuleError("invalid_transition", 409)
    )
    const r = res()
    await reset(req({ body: store }), r)
    expect(r.statusCode).toBe(409)
    flows.reconcileSupplierOrder.mockRejectedValueOnce(new Error("db"))
    await expect(reconcile(req({ body: store }), res())).rejects.toThrow("db")
  })
})

describe("shipments", () => {
  const body = {
    ...store,
    idempotency_key: "key-1",
    items: [{ supplier_order_item_id: "i1", quantity: 2 }],
  }
  it("derives a stable external ref from the idempotency key and marks the source admin", async () => {
    flows.recordShipment.mockResolvedValue({
      created: true,
      shipment: { id: "sh1" },
      order: { id: "so_1" },
    })
    const r = res()
    await shipments(req({ body }), r)
    expect(r.statusCode).toBe(201)
    expect(r.body).toEqual({
      shipment: { id: "sh1" },
      supplier_order: { id: "so_1" },
    })
    const arg = flows.recordShipment.mock.calls[0][1]
    expect(arg).toMatchObject({
      supplier_order_id: "so_1",
      store_id: "store_1",
      source: "admin",
      external_shipment_ref: "admin:key-1",
      carrier_code: null,
      tracking_number: null,
      tracking_url: null,
      status: "pending",
      estimated_delivery: null,
      estimated_delivery_source: null,
      actor: admin,
    })
    expect(Number.isNaN(Date.parse(arg.observed_at))).toBe(false)
  })

  it("a repeat answers 200; an estimate records its source as admin", async () => {
    flows.recordShipment.mockResolvedValue({
      created: false,
      shipment: {},
      order: {},
    })
    const r = res()
    await shipments(
      req({
        body: {
          ...body,
          estimated_delivery: "2026-12-20",
          observed_at: "2026-12-12T10:00:00Z",
        },
      }),
      r
    )
    expect(r.statusCode).toBe(200)
    const arg = flows.recordShipment.mock.calls[0][1]
    expect(arg.estimated_delivery_source).toBe("admin")
    expect(arg.observed_at).toBe("2026-12-12T10:00:00Z")
  })

  it("rejects an item exceeding the order via the flow's 409", async () => {
    flows.recordShipment.mockRejectedValue(
      new SupplierOrderFlowError("shipment_exceeds_order", 409, "too many")
    )
    const r = res()
    await shipments(req({ body }), r)
    expect(r.statusCode).toBe(409)
  })
})
