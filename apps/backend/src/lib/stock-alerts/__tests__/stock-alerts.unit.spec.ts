import { RecordingExceptionPort } from "../../ops/exception-port"
import {
  evaluateVariantStock,
  stockAlertConfig,
  stockAlertsEnabled,
  type OfferStock,
} from "../rules"
import { runStockAlerts, type StockAlertPorts } from "../run"

const NOW = new Date("2026-12-12T12:00:00Z")
const cfg = { low_threshold: 3, max_age_minutes: 60 }
const at = (minAgo: number) => new Date(NOW.getTime() - minAgo * 60000)
const offer = (o: Partial<OfferStock> = {}): OfferStock => ({
  stock_state: "in_stock",
  stock_quantity: 50,
  stock_observed_at: at(5),
  stock_stale: false,
  ...o,
})

describe("evaluateVariantStock", () => {
  it("is quiet for healthy, unknown-quantity and unlinked variants", () => {
    expect(evaluateVariantStock([offer()], cfg, NOW)).toEqual([])
    expect(
      evaluateVariantStock([offer({ stock_quantity: null })], cfg, NOW)
    ).toEqual([])
    expect(evaluateVariantStock([], cfg, NOW)).toEqual([])
  })
  it("flags low stock at the threshold, high when zero", () => {
    expect(
      evaluateVariantStock([offer({ stock_quantity: 3 })], cfg, NOW)[0]
    ).toMatchObject({ kind: "stock_low", severity: "medium" })
    expect(
      evaluateVariantStock(
        [offer({ stock_state: "out_of_stock" })],
        cfg,
        NOW
      )[0]
    ).toMatchObject({ kind: "stock_low", severity: "high" })
    expect(
      evaluateVariantStock([offer({ stock_quantity: 4 })], cfg, NOW)
    ).toEqual([])
  })
  it("another healthy offer covers a low one", () => {
    expect(
      evaluateVariantStock(
        [offer({ stock_quantity: 1 }), offer({ stock_quantity: 20 })],
        cfg,
        NOW
      )
    ).toEqual([])
  })
  it("flags stale evidence (age, null time, stale flag) as stale only", () => {
    for (const o of [
      offer({ stock_observed_at: at(61), stock_quantity: 0 }),
      offer({ stock_observed_at: null }),
      offer({ stock_stale: true }),
    ])
      expect(evaluateVariantStock([o], cfg, NOW)).toMatchObject([
        { kind: "stock_stale" },
      ])
  })
})

describe("config", () => {
  it("is off by default and reads valid env only", () => {
    expect(stockAlertsEnabled({})).toBe(false)
    expect(stockAlertsEnabled({ SUPPLIER_STOCK_ALERTS_ENABLED: "true" })).toBe(
      true
    )
    expect(stockAlertConfig({})).toEqual({
      low_threshold: 3,
      max_age_minutes: 1440,
    })
    expect(
      stockAlertConfig({
        SUPPLIER_STOCK_ALERT_LOW_THRESHOLD: "0",
        SUPPLIER_STOCK_ALERT_MAX_AGE_MINUTES: "-5",
      })
    ).toEqual({ low_threshold: 0, max_age_minutes: 1440 })
  })
})

describe("runStockAlerts", () => {
  const ports = (offers: Record<string, OfferStock[]>): StockAlertPorts => ({
    now: () => NOW,
    listStores: async () => [{ id: "store_1", sales_channel_id: "sc_1" }],
    channelProducts: async () => [
      {
        id: "p1",
        status: "published",
        variant_ids: ["v_low", "v_ok", "v_old"],
      },
      { id: "p2", status: "draft", variant_ids: ["v_draft"] },
    ],
    offersOf: async () => new Map(Object.entries(offers)),
  })
  const offers = {
    v_low: [offer({ stock_quantity: 1 })],
    v_ok: [offer()],
    v_old: [offer({ stock_observed_at: at(500) })],
    v_draft: [offer({ stock_quantity: 0 })],
  }

  it("opens one exception per problem, skips drafts, dedupes reruns", async () => {
    const ex = new RecordingExceptionPort()
    const r1 = await runStockAlerts(ports(offers), ex, cfg)
    expect(r1).toMatchObject({ variants: 3, findings: 2, exceptions: 2 })
    expect(ex.opened.map((e) => e.reason_code).sort()).toEqual([
      "stock_low",
      "stock_stale",
    ])
    expect(ex.opened.map((e) => e.recommended_action)).toEqual(
      expect.arrayContaining(["restock_or_unpublish", "rerun_stock_sync"])
    )
    expect(ex.opened[0]).toMatchObject({
      kind: "inventory_shortage",
      store_id: "store_1",
      approval_required: false,
    })
    const r2 = await runStockAlerts(ports(offers), ex, cfg)
    expect(r2).toMatchObject({ exceptions: 0, deduped: 2 })
    expect(ex.opened).toHaveLength(2)
  })
  it("survives a failing exception port", async () => {
    const r = await runStockAlerts(
      ports(offers),
      {
        open: async () => {
          throw new Error("down")
        },
      },
      cfg
    )
    expect(r).toMatchObject({ findings: 2, exceptions: 0, failed: 2 })
  })
})
