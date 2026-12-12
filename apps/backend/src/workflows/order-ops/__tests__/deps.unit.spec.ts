import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { EXCEPTION_PORT_KEY } from "../../../lib/ops/exception-port"
import {
  DenyAllGovernance,
  GOVERNANCE_PORT_KEY,
} from "../../../lib/ops/governance-port"
import { ORDER_OPS_MODULE } from "../../../modules/order-ops"
import { SUPPLIER_ORDER_MODULE } from "../../../modules/supplier-order"
import { orderOpsConfig, orderOpsDeps } from "../deps"

/** The app-container wiring of the orchestration: what it reads, sends and refuses. */

function container(over: Record<string, unknown> = {}) {
  const graph = jest.fn(async (q: any) => {
    if (q.entity === "order" && q.filters?.id === "order_1")
      return {
        data: [
          {
            id: "order_1",
            display_id: 12,
            email: "buyer@example.test",
            locale: null,
            shipping_address: { country_code: "DE" },
          },
        ],
      }
    if (q.entity === "order" && q.filters?.id === "order_bad")
      return { data: [{ id: "order_bad", email: "not an email" }] }
    if (q.entity === "order" && q.filters?.created_at)
      return { data: [{ id: "order_1" }, { id: "order_2" }] }
    return { data: [] }
  })
  const trace = {
    supplier_orders: [
      {
        // A cancelled supplier order's parcel is never shown (review L1).
        status: "cancelled",
        shipments: [
          {
            id: "shpm_dead",
            carrier_code: "ups",
            tracking_number: "DEAD1",
            tracking_url: "https://ups.example/dead",
            estimated_delivery: null,
          },
        ],
      },
      {
        status: "shipped",
        shipments: [
          {
            id: "shpm_1",
            carrier_code: "dhl",
            tracking_number: "JD0001",
            tracking_url: "https://www.dhl.de/x",
            estimated_delivery: new Date("2026-12-14T00:00:00Z"),
          },
          {
            id: "shpm_2",
            carrier_code: null,
            tracking_number: null,
            tracking_url: null,
            estimated_delivery: null,
          },
        ],
      },
    ],
  }
  const notifications = {
    createNotifications: jest.fn(async () => ({ status: "success" })),
    listNotifications: jest.fn(async () => [] as any[]),
  }
  const logger = { info: jest.fn(), warn: jest.fn() }
  const map: Record<string, unknown> = {
    [ORDER_OPS_MODULE]: { name: "store" },
    [SUPPLIER_ORDER_MODULE]: { getTrace: jest.fn(async () => trace) },
    [ContainerRegistrationKeys.QUERY]: { graph },
    [ContainerRegistrationKeys.LOGGER]: logger,
    [Modules.NOTIFICATION]: notifications,
    ...over,
  }
  return {
    graph,
    notifications,
    logger,
    c: {
      resolve: (k: string) => {
        if (!(k in map)) throw new Error(`unregistered ${k}`)
        return map[k]
      },
    },
  }
}

const notice = (over: Record<string, unknown> = {}) =>
  ({
    id: "ordntc_1",
    order_id: "order_1",
    store_id: "sc_a",
    kind: "shipped",
    subject_ref: "order_1",
    ...over,
  }) as any

describe("orderOpsConfig", () => {
  it("reads bounded tunables and falls back on bad values", () => {
    expect(orderOpsConfig({})).toEqual({
      lease_ms: 120_000,
      notice_lease_ms: 120_000,
      sync_interval_ms: 3_600_000,
      tracking_missing_after_ms: 5 * 86_400_000,
      fulfilment_max_age_ms: 45 * 86_400_000,
      discovery_window_ms: 2 * 86_400_000,
      supplier_cost_tolerance_minor: 0,
    })
    expect(
      orderOpsConfig({ SUPPLIER_COST_TOLERANCE_MINOR: "30" })
        .supplier_cost_tolerance_minor
    ).toBe(30)
    const c = orderOpsConfig({
      ORDER_OPS_SYNC_INTERVAL_S: "600",
      ORDER_OPS_TRACKING_MISSING_AFTER_S: "1",
      ORDER_OPS_FULFILMENT_MAX_DAYS: "10",
      ORDER_OPS_DISCOVERY_WINDOW_S: "abc",
    })
    expect(c).toMatchObject({
      sync_interval_ms: 600_000,
      tracking_missing_after_ms: 5 * 86_400_000,
      fulfilment_max_age_ms: 10 * 86_400_000,
      discovery_window_ms: 2 * 86_400_000,
    })
  })
})

describe("orderOpsDeps", () => {
  it("binds the module, deny-all governance by default, and logs through the Medusa logger", () => {
    const { c, logger } = container()
    const d = orderOpsDeps(c)
    expect(d.store).toEqual({ name: "store" })
    expect(d.governance).toBe(DenyAllGovernance)
    d.log("warn", "x.y", { order_id: "order_1", email: "a@b.c" })
    expect(logger.warn).toHaveBeenCalledWith(
      "[order_ops] x.y order_id=order_1 email=[redacted]"
    )
    expect(d.now()).toBeInstanceOf(Date)
    expect(orderOpsDeps(c, { log: () => undefined }).log).not.toBe(d.log)
  })

  it("survives a container without a logger", () => {
    const { c } = container({ [ContainerRegistrationKeys.LOGGER]: undefined })
    const d = orderOpsDeps({
      resolve: (k) =>
        k === ContainerRegistrationKeys.LOGGER
          ? (() => {
              throw new Error("x")
            })()
          : c.resolve(k),
    })
    expect(() => d.log("info", "e", {})).not.toThrow()
  })

  it("opens exceptions through the bound port and reports a missing or failing port", async () => {
    const open = jest.fn(async () => ({ id: "exc_1", created: true }))
    const input = { kind: "tracking_missing" } as any
    expect(
      await orderOpsDeps(
        container({ [EXCEPTION_PORT_KEY]: { open } }).c
      ).openException(input)
    ).toBe(true)
    expect(open).toHaveBeenCalledWith(input)
    expect(await orderOpsDeps(container().c).openException(input)).toBe(false)
    const failing = { open: async () => Promise.reject(new Error("db")) }
    expect(
      await orderOpsDeps(
        container({ [EXCEPTION_PORT_KEY]: failing }).c
      ).openException(input)
    ).toBe(false)
    const gov = {
      authorize: jest.fn(),
      confirm: jest.fn(),
      isPaused: jest.fn(),
    }
    expect(
      orderOpsDeps(container({ [GOVERNANCE_PORT_KEY]: gov }).c).governance
    ).toBe(gov)
  })

  it("prepares a notice from Medusa and the supplier trace: recipient, locale, market and parcels only", async () => {
    const d = orderOpsDeps(container().c)
    const all = await d.mail.prepare(notice())
    expect(all).toEqual({
      kind: "ready",
      to: "buyer@example.test",
      template: "fulfilment-shipped",
      market: "de",
      data: {
        locale: "de-DE",
        display_id: 12,
        parcels: [
          {
            carrier_code: "dhl",
            tracking_number: "JD0001",
            tracking_url: "https://www.dhl.de/x",
            estimated_delivery: "2026-12-14T00:00:00.000Z",
          },
          {
            carrier_code: null,
            tracking_number: null,
            tracking_url: null,
            estimated_delivery: null,
          },
        ],
      },
    })
    const one = await d.mail.prepare(
      notice({ kind: "partially_shipped", subject_ref: "shpm_2" })
    )
    expect(one.kind === "ready" && one.data.parcels).toHaveLength(1)
    expect(one.kind === "ready" && one.template).toBe(
      "fulfilment-partially-shipped"
    )
    expect(await d.mail.prepare(notice({ order_id: "order_none" }))).toEqual({
      kind: "skip",
      reason: "order_not_found",
    })
    expect(await d.mail.prepare(notice({ order_id: "order_bad" }))).toEqual({
      kind: "skip",
      reason: "invalid_recipient",
    })
  })

  it("sends through the Notification module, refusing anything but a confirmed success", async () => {
    const { c, notifications } = container()
    const d = orderOpsDeps(c)
    const input = {
      to: "buyer@example.test",
      template: "fulfilment-shipped",
      data: {},
      idempotency_key: "k:1",
    }
    await d.mail.send(input)
    expect(notifications.createNotifications).toHaveBeenCalledWith({
      ...input,
      channel: "email",
    })
    notifications.createNotifications.mockResolvedValueOnce({
      status: "pending",
    })
    await expect(d.mail.send(input)).rejects.toThrow("ac-mail:not_confirmed")
    notifications.createNotifications.mockResolvedValueOnce(undefined as any)
    await expect(d.mail.send(input)).rejects.toThrow("ac-mail:not_confirmed")
  })

  it("looks up Medusa's notification record by key", async () => {
    const { c, notifications } = container()
    const d = orderOpsDeps(c)
    expect(await d.mail.lookup("k")).toBeNull()
    for (const s of ["success", "failure", "pending"]) {
      notifications.listNotifications.mockResolvedValueOnce([{ status: s }])
      expect(await d.mail.lookup("k")).toBe(s)
    }
    notifications.listNotifications.mockResolvedValueOnce([{ status: "odd" }])
    expect(await d.mail.lookup("k")).toBe("pending")
    expect(notifications.listNotifications).toHaveBeenCalledWith(
      { idempotency_key: "k" },
      { take: 1 }
    )
  })

  it("chooses the effect mode from the mail transport and lists recent orders", async () => {
    const { c, graph } = container()
    const d = orderOpsDeps(c)
    const before = process.env.MAIL_TRANSPORT
    process.env.MAIL_TRANSPORT = "smtp"
    expect(d.mail.effectMode()).toBe("live")
    process.env.MAIL_TRANSPORT = "memory"
    expect(d.mail.effectMode()).toBe("simulation")
    process.env.MAIL_TRANSPORT = before
    const since = new Date("2026-12-10T00:00:00Z")
    expect(await d.recentOrderIds(since, { skip: 500, take: 7 })).toEqual([
      "order_1",
      "order_2",
    ])
    expect(graph).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filters: { created_at: { $gte: since } },
        pagination: {
          skip: 500,
          take: 7,
          order: { created_at: "ASC", id: "ASC" },
        },
      })
    )
  })

  it("routes supplier calls to the supplier-order workflow functions", () => {
    const d = orderOpsDeps(container().c)
    expect(typeof d.supplier.createForOrder).toBe("function")
    expect(typeof d.supplier.submit).toBe("function")
    expect(typeof d.supplier.sync).toBe("function")
    expect(typeof d.facts.read).toBe("function")
  })
})
