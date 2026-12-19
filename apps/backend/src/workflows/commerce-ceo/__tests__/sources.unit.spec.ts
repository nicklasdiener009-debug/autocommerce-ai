import { Modules } from "@medusajs/framework/utils"
import {
  EXCLUDED_ORDER_STATUSES,
  LEDGER_SCAN_MAX,
  READERS,
  readBusinessState,
  storeExists,
} from "../sources"

const STORE = "acstore_src"
const NOW = new Date("2026-12-11T12:00:00.000Z")
const counted = (n: number) => jest.fn(async () => ({ count: n }))

function container(map: Record<string, unknown>) {
  return {
    resolve: (key: string) => {
      if (key in map) return map[key]
      throw new Error(`not registered: ${key}`)
    },
  }
}

describe("business state readers", () => {
  it("reads counts from every installed module, store-scoped", async () => {
    const orders = {
      listAndCountOrders: jest.fn(async (..._a: unknown[]) => [[], 4]),
    }
    const so = { listScoped: counted(1) }
    const ex = { list: counted(2) }
    const ledger = {
      listEntries: jest.fn(async (f: any) => {
        const rows = [
          {
            id: "e1",
            kind: "supplier_cost",
            amount_minor: 100,
            corrects_entry_id: null,
          },
          {
            id: "e2",
            kind: "supplier_cost",
            amount_minor: 50,
            corrects_entry_id: null,
          },
          {
            id: "e3",
            kind: "supplier_cost",
            amount_minor: 70,
            corrects_entry_id: null,
          },
        ]
        const corrections = [
          {
            id: "c1",
            kind: "correction",
            amount_minor: -100,
            corrects_entry_id: "e1",
          },
          {
            id: "c2",
            kind: "correction",
            amount_minor: -20,
            corrects_entry_id: "e2",
          },
        ]
        const entries =
          f.kind === "correction"
            ? corrections
            : f.status === "estimated"
              ? rows
              : [rows[2], corrections[0]]
        return { entries, count: entries.length }
      }),
    }
    const support = { listCases: counted(1) }
    const c = container({
      store_launch: { getStore: async () => ({ sales_channel_id: "sc_1" }) },
      [Modules.ORDER]: orders,
      supplier_order: so,
      ops_exception: ex,
      finance_ledger: ledger,
      support,
    })
    const s = await readBusinessState(c, STORE, NOW)
    const m = Object.fromEntries(
      s.sources.map((x) => [
        x.source,
        x.status === "available" ? x.metrics : x.reason,
      ])
    )
    expect(m.orders).toEqual({
      "orders.count_24h": { value: 4, label: "actual" },
      "orders.count_7d": { value: 4, label: "actual" },
    })
    expect(m.supplier_orders).toEqual({
      "supplier_orders.attention_count": { value: 4, label: "actual" },
      "supplier_orders.awaiting_approval_count": { value: 1, label: "actual" },
    })
    expect(m.exceptions).toEqual({
      "exceptions.open_count": { value: 6, label: "actual" },
      "exceptions.high_open_count": { value: 12, label: "actual" },
    })
    // e1 was superseded to zero by its correction; e2 was only partly corrected.
    expect(m.ledger).toEqual({
      "ledger.estimated_entries_7d": { value: 2, label: "actual" },
      "ledger.pending_entries_7d": { value: 1, label: "actual" },
    })
    expect(m.support).toEqual({
      "support.open_cases": { value: 5, label: "actual" },
      "support.escalated_cases": { value: 1, label: "actual" },
    })
    expect(m.campaigns).toBe("source_not_installed")
    expect((orders.listAndCountOrders.mock.calls[0] as any)[0]).toMatchObject({
      sales_channel_id: "sc_1",
      status: { $nin: EXCLUDED_ORDER_STATUSES },
      is_draft_order: false,
    })
    for (const call of so.listScoped.mock.calls as any[])
      expect(call[0].store_id).toBe(STORE)
    for (const call of ex.list.mock.calls as any[])
      expect(call[0].store_id).toBe(STORE)
    for (const call of ledger.listEntries.mock.calls as any[])
      expect(call[0].store_id).toBe(STORE)
    for (const call of support.listCases.mock.calls as any[])
      expect(call[0]).toBe(STORE)
  })

  it("shows uninstalled, failing, unresolved and slow sources as unavailable", async () => {
    const c = container({
      [Modules.ORDER]: { listAndCountOrders: async () => [[], 1] },
      supplier_order: null,
      ops_exception: { list: async () => ({ count: -1 }) },
      finance_ledger: { listEntries: () => new Promise(() => undefined) },
    })
    const s = await readBusinessState(c, "acstore_x", NOW, READERS, 50)
    const reasons = Object.fromEntries(
      s.sources.map((x) => [x.source, x.reason])
    )
    expect(reasons).toEqual({
      orders: "store_not_resolved",
      supplier_orders: "source_not_installed",
      exceptions: "source_error",
      ledger: "source_timeout",
      support: "source_not_installed",
      campaigns: "source_not_installed",
      stores: "source_not_installed",
      markets: "source_not_installed",
      products: "source_not_installed",
      suppliers: "source_not_installed",
      inventory: "source_error",
      revenue: "source_timeout",
      costs: "source_timeout",
      refunds: "source_timeout",
      profitability: "source_error",
      system_health: "source_error",
      budgets: "source_not_installed",
      approvals: "source_not_installed",
      risks: "source_error",
      objectives: "source_not_installed",
    })
  })

  it("makes the ledger unavailable above its scan limit", async () => {
    const c = container({
      finance_ledger: {
        listEntries: async () => ({ entries: [], count: LEDGER_SCAN_MAX + 1 }),
      },
    })
    const s = await readBusinessState(c, STORE, NOW)
    expect(s.sources.find((x) => x.source === "ledger")!.reason).toBe(
      "ledger_scan_limit"
    )
  })

  it("knows which stores exist: store_profile, else a sales channel (review M1)", async () => {
    const launch = {
      getStore: async (id: string) =>
        id === "acstore_1" ? { id } : Promise.reject(new Error("404")),
    }
    const channels = {
      listSalesChannels: async (f: { id: string }) =>
        f.id === "sc_1" ? [{ id: "sc_1" }] : [],
    }
    const c = container({
      store_launch: launch,
      [Modules.SALES_CHANNEL]: channels,
    })
    expect(await storeExists(c, "acstore_1")).toBe(true)
    expect(await storeExists(c, "sc_1")).toBe(true)
    expect(await storeExists(c, "acstore_none")).toBe(false)
    expect(await storeExists(c, "bad id!")).toBe(false)
    expect(await storeExists(container({}), "sc_1")).toBe(false)
  })

  it("uses a sales channel id as the store key until store_profile exists (2.3)", async () => {
    const orders = {
      listAndCountOrders: jest.fn(async (..._a: unknown[]) => [[], 2]),
    }
    const s = await readBusinessState(
      container({ [Modules.ORDER]: orders }),
      "sc_standin",
      NOW
    )
    expect(s.sources[0].status).toBe("available")
    expect(
      (orders.listAndCountOrders.mock.calls[0] as any)[0].sales_channel_id
    ).toBe("sc_standin")
  })
})
