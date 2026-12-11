import pricingAlertsJob, { config } from "../../../jobs/pricing-alerts"
import { EXCEPTION_PORT_KEY } from "../../../lib/ops/exception-port"
import { ALERT_EXCEPTION_KIND, costMaxAgeS, runPricingAlerts } from "../alerts"
import { container } from "./fakes"
import { NOW, costModel, inputs } from "./fixtures"

const S = "acstore_a"
const snap = (variant_id: string, over: Record<string, unknown> = {}) => ({
  store_id: S,
  variant_id,
  region_id: null,
  proposal_id: `pprop_${variant_id}`,
  inputs: inputs(S, variant_id),
  cost_observed_at: NOW,
  ...over,
})

describe("runPricingAlerts", () => {
  it("raises alerts with exceptions once, refreshes them, then resolves them when fixed", async () => {
    const t = container()
    t.pricing.snapshots = [snap("v_low"), snap("v_ok"), snap("v_noprice")]
    t.prices.prices.set(`${S}|v_low|`, 1500)
    t.prices.prices.set(`${S}|v_ok|`, 2500)
    const first = await runPricingAlerts(t.c, {
      now: NOW,
      cost_max_age_s: 3600,
    })
    expect(first).toEqual({
      checked: 2,
      skipped: 1,
      raised: 1,
      refreshed: 0,
      resolved: 0,
      exceptions: 1,
    })
    expect(t.pricing.alerts[0]).toMatchObject({
      kind: "margin_below_minimum",
      variant_id: "v_low",
      details: expect.objectContaining({ proposal_id: "pprop_v_low" }),
    })
    expect(t.exceptions.opened[0]).toMatchObject({
      kind: ALERT_EXCEPTION_KIND,
      reason_code: "margin_below_minimum",
      store_id: S,
      subject_type: "pricing_alert",
    })

    const second = await runPricingAlerts(t.c, {
      now: NOW,
      cost_max_age_s: 3600,
    })
    expect(second).toMatchObject({ raised: 0, refreshed: 1, exceptions: 0 })

    t.prices.prices.set(`${S}|v_low|`, 2500)
    const third = await runPricingAlerts(t.c, {
      now: NOW,
      cost_max_age_s: 3600,
    })
    expect(third).toMatchObject({ resolved: 1 })
    expect(t.pricing.alerts[0].status).toBe("resolved")
  })

  it("missing cost data and stale rates; a store read failure is skipped and logged", async () => {
    const t = container()
    const missing = inputs(S, "v_missing")
    missing.cost_model = costModel(S, "v_missing", { supplier_cost: null })
    t.pricing.snapshots = [snap("v_missing", { inputs: missing })]
    t.prices.prices.set(`${S}|v_missing|`, 2500)
    const r = await runPricingAlerts(t.c, { now: NOW })
    expect(r.raised).toBe(1)
    expect(t.pricing.alerts[0].kind).toBe("cost_data_missing")
    t.prices.readFail = true
    expect(await runPricingAlerts(t.c, { now: NOW })).toMatchObject({
      skipped: 1,
      checked: 0,
    })
    expect(t.logs.join("\n")).toContain("alerts.read_failed")
  })

  it("writes alerts even without an exception port, and logs it", async () => {
    const t = container()
    delete t.registry[EXCEPTION_PORT_KEY]
    t.pricing.snapshots = [snap("v_low")]
    t.prices.prices.set(`${S}|v_low|`, 1500)
    expect(await runPricingAlerts(t.c, { now: NOW })).toMatchObject({
      raised: 1,
      exceptions: 0,
    })
    expect(t.logs.join("\n")).toContain("exception.port_missing")
  })

  it("a failing exception port is logged; the alert stays", async () => {
    const t = container({
      [EXCEPTION_PORT_KEY]: {
        open: async () => {
          throw Object.assign(new Error(), { code: "db_down" })
        },
      },
    })
    t.pricing.snapshots = [snap("v_low")]
    t.prices.prices.set(`${S}|v_low|`, 1500)
    expect(await runPricingAlerts(t.c)).toMatchObject({
      raised: 1,
      exceptions: 0,
    })
    expect(t.logs.join("\n")).toContain("exception.open_failed")
  })

  it("cost max age from the environment", () => {
    expect(costMaxAgeS({ PRICING_COST_MAX_AGE_S: "60" })).toBe(60)
    expect(costMaxAgeS({ PRICING_COST_MAX_AGE_S: "x" })).toBe(604800)
    expect(costMaxAgeS({})).toBe(604800)
  })
})

describe("pricing-alerts job", () => {
  it("runs the check and logs the counts", async () => {
    const t = container()
    await pricingAlertsJob(t.c as any)
    expect(t.logs.join("\n")).toContain("alerts.run")
    expect(config).toEqual({
      name: "ac-pricing-alerts",
      schedule: "17 * * * *",
    })
  })

  it("logs a failure by code only", async () => {
    const t = container()
    t.pricing.alertSnapshots = async () => {
      throw Object.assign(new Error("secret detail"), { code: "boom" })
    }
    await pricingAlertsJob(t.c as any)
    expect(t.logs.join("\n")).toContain("alerts.failed")
    expect(t.logs.join("\n")).not.toContain("secret detail")
    t.pricing.alertSnapshots = async () => {
      throw new Error("no code")
    }
    await pricingAlertsJob(t.c as any)
    expect(t.logs.join("\n")).toContain("unknown")
  })
})
