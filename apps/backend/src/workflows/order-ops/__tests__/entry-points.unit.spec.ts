/**
 * The thin Medusa entry points of AG-009-04 (subscribers, jobs) and the job
 * runner: they pass only well-formed input on, never throw into Medusa, run
 * each sweep under a job lease and keep their names and schedules.
 */
const ingestOrder = jest.fn()
const onBusinessEvent = jest.fn()
const runOrderOpsSweep = jest.fn()
const runSupplierOrderSweep = jest.fn()
const settle = jest.fn()
const logs: unknown[][] = []
const store = {
  acquireJobLease: jest.fn(),
  releaseJobLease: jest.fn(),
}
const deps = { store, log: (...a: unknown[]) => logs.push(a) }
const orderOpsDeps = jest.fn((..._a: unknown[]) => deps)

jest.mock("../deps", () => ({
  orderOpsDeps: (...a: unknown[]) => orderOpsDeps(...a),
}))
jest.mock("../flows", () => ({
  ingestOrder: (...a: unknown[]) => ingestOrder(...a),
  onBusinessEvent: (...a: unknown[]) => onBusinessEvent(...a),
  runOrderOpsSweep: (...a: unknown[]) => runOrderOpsSweep(...a),
  WAKE_EVENTS: ["ac.supplier_order.accepted", "ac.shipment.updated"],
}))
jest.mock("../supplier-sweep", () => ({
  runSupplierOrderSweep: (...a: unknown[]) => runSupplierOrderSweep(...a),
}))
jest.mock("../../supplier-orders/steps", () => ({
  settle: (...a: unknown[]) => settle(...a),
}))

import orderPlaced, {
  config as orderPlacedConfig,
} from "../../../subscribers/order-ops-order-placed"
import supplierEvents, {
  config as supplierEventsConfig,
} from "../../../subscribers/order-ops-supplier-events"
import orderOpsSweep, {
  config as orderOpsSweepConfig,
} from "../../../jobs/order-ops-sweep"
import supplierOrderSweep, {
  config as supplierOrderSweepConfig,
} from "../../../jobs/supplier-order-sweep"
import { JOB_TTL_MS, scheduleEnabled } from "../jobs"

const container = { resolve: jest.fn() } as any

beforeEach(() => {
  process.env.ORDER_OPS_SCHEDULE = "on"
  jest.clearAllMocks()
  logs.length = 0
  store.acquireJobLease.mockResolvedValue(true)
  store.releaseJobLease.mockResolvedValue(undefined)
})

describe("order.placed subscriber", () => {
  it("ingests an order id and swallows failures", async () => {
    ingestOrder.mockResolvedValueOnce({ status: "routed" })
    await orderPlaced({ event: { data: { id: "order_01" } }, container } as any)
    expect(orderOpsDeps).toHaveBeenCalledWith(container)
    expect(ingestOrder).toHaveBeenCalledWith(deps, { order_id: "order_01" })
    ingestOrder.mockRejectedValueOnce(new Error("db down"))
    await expect(
      orderPlaced({ event: { data: { id: "order_02" } }, container } as any)
    ).resolves.toBeUndefined()
  })

  it.each([undefined, {}, { id: 7 }, { id: "cart_01" }])(
    "ignores a malformed payload %p",
    async (data) => {
      await orderPlaced({ event: { data }, container } as any)
      expect(ingestOrder).not.toHaveBeenCalled()
    }
  )

  it("keeps its event and subscriber id", () => {
    expect(orderPlacedConfig).toEqual({
      event: "order.placed",
      context: { subscriberId: "ac-order-ops-order-placed" },
    })
  })
})

describe("supplier and shipment events subscriber", () => {
  it("passes the event on and swallows failures", async () => {
    const data = { type: "ac.shipment.updated", event_id: "01J" }
    onBusinessEvent.mockResolvedValueOnce({ status: "routed" })
    await supplierEvents({ event: { data }, container } as any)
    expect(onBusinessEvent).toHaveBeenCalledWith(deps, data)
    onBusinessEvent.mockRejectedValueOnce(new Error("x"))
    await expect(
      supplierEvents({ event: { data }, container } as any)
    ).resolves.toBeUndefined()
  })

  it.each([undefined, null, "text"])("ignores %p", async (data) => {
    await supplierEvents({ event: { data }, container } as any)
    expect(onBusinessEvent).not.toHaveBeenCalled()
  })

  it("subscribes to the wake events", () => {
    expect(supplierEventsConfig).toEqual({
      event: ["ac.supplier_order.accepted", "ac.shipment.updated"],
      context: { subscriberId: "ac-order-ops-supplier-events" },
    })
  })
})

describe("sweep jobs", () => {
  it("keep their names and schedules", () => {
    expect(orderOpsSweepConfig).toEqual({
      name: "ac-order-ops-sweep",
      schedule: "* * * * *",
    })
    expect(supplierOrderSweepConfig).toEqual({
      name: "ac-supplier-order-sweep",
      schedule: "* * * * *",
    })
  })

  it("run the sweep under the job lease, log counts and release", async () => {
    runOrderOpsSweep.mockResolvedValueOnce({ advanced: 2 })
    await orderOpsSweep(container)
    expect(store.acquireJobLease).toHaveBeenCalledWith(
      expect.objectContaining({ name: "order_ops_sweep", ttl_ms: JOB_TTL_MS })
    )
    expect(runOrderOpsSweep).toHaveBeenCalledWith(deps, { limit: 25 })
    expect(store.releaseJobLease).toHaveBeenCalledWith(
      expect.objectContaining({ name: "order_ops_sweep" })
    )
    expect(logs).toEqual([["info", "order_ops_sweep.done", { advanced: 2 }]])

    runSupplierOrderSweep.mockImplementationOnce(async (_d, i) => {
      await i.emit({ events: [] })
      return { swept: 1 }
    })
    await supplierOrderSweep(container)
    expect(runSupplierOrderSweep).toHaveBeenCalledWith(
      deps,
      expect.objectContaining({ limit: 50 })
    )
    expect(settle).toHaveBeenCalledWith(container, { events: [] })
  })

  it("are off unless ORDER_OPS_SCHEDULE=on", async () => {
    expect(scheduleEnabled({})).toBe(false)
    expect(scheduleEnabled({ ORDER_OPS_SCHEDULE: "true" })).toBe(false)
    expect(scheduleEnabled({ ORDER_OPS_SCHEDULE: "on" })).toBe(true)
    delete process.env.ORDER_OPS_SCHEDULE
    await orderOpsSweep(container)
    await supplierOrderSweep(container)
    expect(orderOpsDeps).not.toHaveBeenCalled()
    expect(store.acquireJobLease).not.toHaveBeenCalled()
  })

  it("skip while another worker holds the lease", async () => {
    store.acquireJobLease.mockResolvedValue(false)
    await orderOpsSweep(container)
    await supplierOrderSweep(container)
    expect(runOrderOpsSweep).not.toHaveBeenCalled()
    expect(runSupplierOrderSweep).not.toHaveBeenCalled()
    expect(store.releaseJobLease).not.toHaveBeenCalled()
    expect(logs).toEqual([])
  })

  it("never throw: a failing run is logged by error name and the lease released", async () => {
    runOrderOpsSweep.mockRejectedValueOnce(new TypeError("details stay out"))
    store.releaseJobLease.mockRejectedValueOnce(new Error("gone"))
    await expect(orderOpsSweep(container)).resolves.toBeUndefined()
    runSupplierOrderSweep.mockRejectedValueOnce("odd")
    await expect(supplierOrderSweep(container)).resolves.toBeUndefined()
    store.acquireJobLease.mockRejectedValueOnce(new RangeError("db"))
    await expect(orderOpsSweep(container)).resolves.toBeUndefined()
    expect(logs).toEqual([
      ["warn", "order_ops_sweep.failed", { error: "TypeError" }],
      ["warn", "supplier_order_sweep.failed", { error: "unknown" }],
      ["warn", "order_ops_sweep.failed", { error: "RangeError" }],
    ])
  })
})
