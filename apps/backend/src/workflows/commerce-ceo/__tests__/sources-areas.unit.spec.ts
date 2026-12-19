import { readBusinessState } from "../sources"
import { AREA_READERS, PROFIT_ORDERS_MAX } from "../sources-areas"
import { BUSINESS_AREAS, STATE_SOURCES } from "../../../lib/commerce-ceo/types"
import { buildReport } from "../../../lib/commerce-ceo/report"

const findings = jest.fn(async (..._a: unknown[]) => ({
  findings: [] as any[],
}))
const channelProducts = jest.fn(async (..._a: unknown[]) => [] as any[])
jest.mock("../../../lib/monitoring/load", () => ({
  monitoringReport: (...a: unknown[]) => findings(...a),
}))
jest.mock("../../../lib/monitoring/medusa", () => ({
  containerMonitoringPorts: () => ({
    channelProducts: (...a: unknown[]) => channelProducts(...a),
  }),
}))

const STORE = "acstore_area"
const NOW = new Date("2026-12-11T12:00:00.000Z")

function container(map: Record<string, unknown>) {
  return {
    resolve: (key: string) => {
      if (key in map) return map[key]
      throw new Error(`not registered: ${key}`)
    },
  }
}
const profile = (o: Record<string, unknown> = {}) => ({
  getStore: async () => ({
    sales_channel_id: "sc_1",
    publication_enabled: true,
    restart_required: false,
    ...o,
  }),
})
const run = (source: keyof typeof AREA_READERS, map: Record<string, unknown>) =>
  AREA_READERS[source]!(container(map), STORE, NOW)

describe("business state: the other areas of section 40", () => {
  beforeEach(() => {
    findings.mockClear()
    channelProducts.mockClear()
  })

  it("every area of section 40 maps to a source and every source has a reader", () => {
    expect(Object.keys(BUSINESS_AREAS)).toHaveLength(19)
    for (const src of Object.values(BUSINESS_AREAS))
      expect(STATE_SOURCES).toContain(src)
    const core = [
      "orders",
      "supplier_orders",
      "exceptions",
      "ledger",
      "support",
    ]
    for (const s of STATE_SOURCES)
      if (!core.includes(s)) expect(AREA_READERS[s]).toBeDefined()
  })

  it("stores: publication and restart flags as 0 or 1", async () => {
    expect(
      await run("stores", { store_launch: profile({ restart_required: true }) })
    ).toEqual({ "stores.publication_enabled": 1, "stores.restart_required": 1 })
  })

  it("an unresolved store is unavailable, not zero", async () => {
    const c = container({
      store_launch: {
        getStore: async () => {
          throw new Error("nope")
        },
      },
    })
    const s = await readBusinessState(c, STORE, NOW, {
      stores: AREA_READERS.stores!,
    } as any)
    expect(s.sources.find((x) => x.source === "stores")).toMatchObject({
      status: "unavailable",
      reason: "store_not_resolved",
      metrics: {},
    })
  })

  it("markets: localisation gaps, store scoped", async () => {
    const listLocalisation = jest.fn(async (_id: string, f: any) => ({
      count: f.status === "missing" ? 3 : 1,
    }))
    expect(
      await run("markets", { store_registry: { listLocalisation } })
    ).toEqual({
      "markets.localisation_missing_count": 3,
      "markets.localisation_machine_draft_count": 1,
    })
    for (const call of listLocalisation.mock.calls) expect(call[0]).toBe(STORE)
  })

  it("products: published and unpublished from the store's sales channel", async () => {
    channelProducts.mockResolvedValueOnce([
      { id: "p1", status: "published" },
      { id: "p2", status: "draft" },
      { id: "p3", status: "published" },
    ])
    expect(await run("products", { store_launch: profile() })).toEqual({
      "products.published_count": 2,
      "products.unpublished_count": 1,
    })
    expect(channelProducts).toHaveBeenCalledWith("sc_1")
  })

  it("suppliers: active and other, shared by all stores", async () => {
    const listSuppliers = async () => [
      { status: "active" },
      { status: "paused" },
      { status: "configured" },
    ]
    expect(await run("suppliers", { supplier: { listSuppliers } })).toEqual({
      "suppliers.active_count": 1,
      "suppliers.not_active_count": 2,
    })
  })

  it("inventory, costs and system health share one monitoring pass", async () => {
    findings.mockResolvedValue({
      findings: [
        { code: "stock_stale", severity: "medium" },
        { code: "stock_stale", severity: "medium" },
        { code: "cost_stale", severity: "medium" },
        { code: "store_misconfigured", severity: "high" },
      ],
    })
    const ledger = { listEntries: jest.fn(async () => ({ count: 4 })) }
    const c = container({ finance_ledger: ledger })
    expect(await AREA_READERS.inventory!(c, STORE, NOW)).toEqual({
      "inventory.stale_stock_findings": 2,
    })
    expect(await AREA_READERS.costs!(c, STORE, NOW)).toEqual({
      "costs.supplier_cost_entries_7d": 4,
      "costs.stale_cost_findings": 1,
    })
    expect(await AREA_READERS.system_health!(c, STORE, NOW)).toEqual({
      "system_health.store_misconfigured_findings": 1,
      "system_health.high_findings": 1,
    })
    expect(findings).toHaveBeenCalledTimes(1)
    expect((findings.mock.calls[0] as any)[1]).toEqual({ store_id: STORE })
  })

  it("revenue and refunds count ledger entries of the last 7 days, store scoped", async () => {
    const listEntries = jest.fn(async (f: any) => ({
      count: {
        customer_capture_ref: 9,
        customer_refund_ref: 2,
        supplier_refund: 1,
        chargeback: 0,
      }[f.kind as string] as number,
    }))
    const c = { finance_ledger: { listEntries } }
    expect(await run("revenue", c)).toEqual({ "revenue.capture_entries_7d": 9 })
    expect(await run("refunds", c)).toEqual({
      "refunds.customer_refund_entries_7d": 2,
      "refunds.supplier_refund_entries_7d": 1,
      "refunds.chargeback_entries_7d": 0,
    })
    for (const [f] of listEntries.mock.calls as any[]) {
      expect(f.store_id).toBe(STORE)
      expect(f.from).toEqual(new Date(NOW.getTime() - 7 * 86_400_000))
    }
  })

  it("profitability: loss only on confirmed entries; unreadable totals make it unavailable", async () => {
    const net: Record<string, number | null> = { o1: -5, o2: 100, o3: 0 }
    const mk = (extra: Record<string, unknown> = {}) => ({
      finance_ledger: {
        orderIdsInPeriod: async () => ["o1", "o2", "o3"],
        orderTotals: async (_s: string, id: string) => [
          { overflow: false, confirmed: { net: net[id] } },
        ],
        ...extra,
      },
    })
    expect(await run("profitability", mk())).toEqual({
      "profitability.orders_measured_7d": 3,
      "profitability.loss_making_orders_7d": 1,
    })
    net.o2 = null
    await expect(run("profitability", mk())).rejects.toMatchObject({
      reason: "total_unreadable",
    })
    await expect(
      run("profitability", {
        finance_ledger: {
          orderIdsInPeriod: async () =>
            Array.from({ length: PROFIT_ORDERS_MAX + 1 }, (_, i) => `o${i}`),
        },
      })
    ).rejects.toMatchObject({ reason: "scan_limit" })
  })

  it("marketing: campaigns by state, store scoped", async () => {
    const findCampaigns = jest.fn(async (_s: string, f: any) => ({
      count:
        f.status[0] === "active"
          ? 2
          : f.status[0] === "awaiting_approval"
            ? 1
            : 4,
    }))
    expect(
      await run("campaigns", { marketing_ops: { findCampaigns } })
    ).toEqual({
      "marketing.active_campaigns": 2,
      "marketing.awaiting_approval_campaigns": 1,
      "marketing.attention_campaigns": 4,
    })
    for (const call of findCampaigns.mock.calls) expect(call[0]).toBe(STORE)
  })

  it("budgets: configured and over the limit", async () => {
    const listBudgets = jest.fn(async () => [
      { limit_minor: 100, spent_minor: 150 },
      { limit_minor: 100, spent_minor: 100 },
      { limit_minor: null, spent_minor: 999 },
    ])
    expect(await run("budgets", { governance: { listBudgets } })).toEqual({
      "budgets.configured_count": 2,
      "budgets.over_limit_count": 1,
    })
    expect((listBudgets.mock.calls[0] as any)[0].store_id).toBe(STORE)
  })

  it("approvals: pending only, store scoped", async () => {
    const listApprovals = jest.fn(async () => [{}, {}])
    expect(await run("approvals", { governance: { listApprovals } })).toEqual({
      "approvals.pending_count": 2,
    })
    expect(listApprovals.mock.calls[0]).toEqual([
      expect.objectContaining({ store_id: STORE, decision: "pending" }),
    ])
  })

  it("risks: open risk_review exceptions", async () => {
    const list = jest.fn(async (f: any) => ({
      count: f.status === "open" ? 2 : 1,
    }))
    expect(await run("risks", { ops_exception: { list } })).toEqual({
      "risks.open_risk_review_count": 4,
    })
    for (const [f] of list.mock.calls as any[]) {
      expect(f.store_id).toBe(STORE)
      expect(f.kind).toBe("risk_review")
    }
  })

  it("objectives: active objectives of the store", async () => {
    const listObjectives = jest.fn(async () => [{}, {}, {}])
    expect(
      await run("objectives", { commerce_ceo: { listObjectives } })
    ).toEqual({ "objectives.active_count": 3 })
    expect(listObjectives).toHaveBeenCalledWith(STORE)
  })

  it("a bad count from a module is unavailable, never zero", async () => {
    const c = container({
      governance: {
        listApprovals: async () => {
          throw new Error("db")
        },
      },
    })
    const s = await readBusinessState(c, STORE, NOW, {
      approvals: AREA_READERS.approvals!,
    } as any)
    expect(s.sources.find((x) => x.source === "approvals")).toMatchObject({
      status: "unavailable",
      label: "unknown",
      metrics: {},
    })
  })

  it("the report lists all 19 areas with the source status", async () => {
    const c = container({ store_launch: profile() })
    const state = await readBusinessState(c, STORE, NOW)
    const body = buildReport({
      kind: "daily",
      store_id: STORE,
      period: { start: new Date(NOW.getTime() - 86_400_000), end: NOW },
      generated_at: NOW,
      state,
      decisions: [],
      decisions_total: 0,
      cycles: [],
      proposals_pending: 0,
    })
    expect(body.areas).toHaveLength(19)
    expect(body.areas.find((a) => a.area === "stores")).toMatchObject({
      source: "stores",
      status: "available",
      label: "actual",
    })
    expect(body.areas.find((a) => a.area === "fulfilment")!.source).toBe(
      "supplier_orders"
    )
    expect(body.areas.find((a) => a.area === "budgets")).toMatchObject({
      status: "unavailable",
      label: "unknown",
    })
  })
})
