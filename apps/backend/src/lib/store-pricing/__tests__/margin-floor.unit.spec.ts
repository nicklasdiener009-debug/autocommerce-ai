import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../ops/exception-port"
import { PricingError } from "../../../modules/pricing/errors"
import { marginAt, type ProposalInputs } from "../../../modules/pricing/rules"
import {
  COST_SOURCE_KEY,
  type CostSource,
} from "../../../workflows/pricing/cost-source"
import { checkCheckoutMarginFloor } from "../../../workflows/pricing/checkout-margin"
import {
  NOW,
  costModel,
  inputs,
} from "../../../workflows/pricing/__tests__/fixtures"
import {
  MARGIN_FLOOR_BP,
  effectiveFloorBp,
  grossUnitPriceMinor,
  netUnitPriceMinor,
} from "../../pricing/margin-floor"
import { evaluateMarginFloor, type MarginLine } from "../margin-floor"

/**
 * B130-06 margin floor at checkout. Fixture cost data (FIXTURE): supplier
 * cost 800 + supplier shipping 300, fee 1.5 % + 25, NL test VAT 21 %.
 */

const line = (unit_price: number, over: Partial<MarginLine> = {}) => ({
  variant_id: "variant_1",
  quantity: 1,
  unit_price,
  adjustments: [] as number[],
  ...over,
})

/** Smallest VAT-inclusive price with margin >= 20 % (real formula). */
function floorPrice(i: ProposalInputs): number {
  for (let p = 1; p < 100_000; p++) {
    const m = marginAt(i, p, NOW).margin_bp
    if (m !== null && m >= MARGIN_FLOOR_BP) return p
  }
  throw new Error("no floor")
}

const FLOOR = floorPrice(inputs())
const derive =
  (i: ProposalInputs = inputs()) =>
  async () =>
    i

describe("margin floor constants (B130-06)", () => {
  it("is 20 % and a rule set can only make it stricter", () => {
    expect(MARGIN_FLOOR_BP).toBe(2000)
    expect(effectiveFloorBp()).toBe(2000)
    expect(effectiveFloorBp(1500)).toBe(2000)
    expect(effectiveFloorBp(2500)).toBe(2500)
  })

  it("rounds a split line discount down, never up", () => {
    expect(netUnitPriceMinor(1000, 3, 1)).toBe(999)
    expect(netUnitPriceMinor(1000, 3, 3)).toBe(999)
    expect(netUnitPriceMinor(1000, 3, 4)).toBe(998)
    expect(netUnitPriceMinor(1000, 0, 0)).toBe(0)
    expect(netUnitPriceMinor(1000, 1, 2000)).toBe(0)
  })

  it("grosses up a net price with VAT, rounding down", () => {
    expect(grossUnitPriceMinor(1000, true, 2100)).toBe(1000)
    expect(grossUnitPriceMinor(1000, false, 2100)).toBe(1210)
    expect(grossUnitPriceMinor(999, false, 1900)).toBe(1188)
  })
})

describe("evaluateMarginFloor (B130-06)", () => {
  it("sells at the floor price and refuses one cent below", async () => {
    expect(marginAt(inputs(), FLOOR, NOW).margin_bp).toBeGreaterThanOrEqual(
      2000
    )
    expect(await evaluateMarginFloor([line(FLOOR)], derive(), NOW)).toBeNull()
    expect(
      await evaluateMarginFloor([line(FLOOR - 1)], derive(), NOW)
    ).toMatchObject({
      reason: "below_margin_floor",
      variant_id: "variant_1",
      floor_bp: 2000,
    })
  })

  it("checks the price after promotions, split per unit and rounded down", async () => {
    // 3 units at FLOOR + 1 cent off the line: (3*FLOOR - 1)/3 -> FLOOR - 1.
    expect(
      await evaluateMarginFloor(
        [line(FLOOR, { quantity: 3, adjustments: [1] })],
        derive(),
        NOW
      )
    ).toMatchObject({ reason: "below_margin_floor" })
    // 3 units at FLOOR + 1 with 3 cents off: exactly FLOOR per unit.
    expect(
      await evaluateMarginFloor(
        [line(FLOOR + 1, { quantity: 3, adjustments: [3] })],
        derive(),
        NOW
      )
    ).toBeNull()
  })

  it("checks VAT-exclusive prices on the grossed-up price", async () => {
    // A net price is grossed up with the market VAT before the check.
    const net = Math.floor((FLOOR * 10000) / 12100)
    expect(
      await evaluateMarginFloor(
        [line(net + 1, { tax_inclusive: false })],
        derive(),
        NOW
      )
    ).toBeNull()
    expect(
      await evaluateMarginFloor(
        [line(net - 10, { tax_inclusive: false })],
        derive(),
        NOW
      )
    ).toMatchObject({ reason: "below_margin_floor" })
  })

  it("uses a stricter store rule set", async () => {
    const strict = inputs("acstore_a", "variant_1", {
      rule_set: { ...inputs().rule_set, min_contribution_margin_bp: 3000 },
    })
    expect(
      await evaluateMarginFloor([line(FLOOR)], derive(strict), NOW)
    ).toMatchObject({ reason: "below_margin_floor", floor_bp: 3000 })
  })

  it("treats an incomplete cost model as a breach", async () => {
    const missing = inputs("acstore_a", "variant_1", {
      cost_model: costModel("acstore_a", "variant_1", {
        supplier_shipping: null,
      }),
    })
    expect(
      await evaluateMarginFloor([line(FLOOR * 10)], derive(missing), NOW)
    ).toMatchObject({ reason: "cost_data_missing", code: "cost_incomplete" })
  })

  it("treats a cost source refusal (no offer, no profile) as a breach", async () => {
    const fail = async () => {
      throw new PricingError("cost_profile_missing", 409, "no profile")
    }
    expect(
      await evaluateMarginFloor([line(FLOOR * 10)], fail, NOW)
    ).toMatchObject({
      reason: "cost_data_missing",
      code: "cost_profile_missing",
      floor_bp: 2000,
    })
  })

  it("lets other errors fail closed", async () => {
    const boom = async () => {
      throw new Error("db down")
    }
    await expect(evaluateMarginFloor([line(FLOOR)], boom, NOW)).rejects.toThrow(
      "db down"
    )
  })

  it("derives once per variant and stops at the first breach", async () => {
    const calls: string[] = []
    const d = async (v: string) => {
      calls.push(v)
      return inputs("acstore_a", v)
    }
    const r = await evaluateMarginFloor(
      [
        line(FLOOR),
        line(FLOOR, { quantity: 2 }),
        line(FLOOR - 1, { variant_id: "variant_2" }),
        line(FLOOR, { variant_id: "variant_3" }),
      ],
      d,
      NOW
    )
    expect(r).toMatchObject({ variant_id: "variant_2" })
    expect(calls).toEqual(["variant_1", "variant_2"])
  })
})

describe("checkCheckoutMarginFloor (B130-06, two stores)", () => {
  const storeA = { id: "acstore_a", market: "nl", currency: "eur" }
  const storeB = { id: "acstore_b", market: "nl", currency: "eur" }

  function setup() {
    const port = new RecordingExceptionPort()
    // Store B pays its supplier more for the same variant.
    const source: CostSource = {
      async derive(store, variant_id) {
        const i = inputs(store.id, variant_id)
        return {
          inputs:
            store.id === "acstore_b"
              ? {
                  ...i,
                  cost_model: costModel(store.id, variant_id, {
                    supplier_cost: 1200,
                  }),
                }
              : i,
          cost_observed_at: NOW,
        }
      },
    }
    const reg: Record<string, unknown> = {
      [COST_SOURCE_KEY]: source,
      [EXCEPTION_PORT_KEY]: port,
    }
    const container = {
      resolve: (k: string) => {
        if (!(k in reg)) throw new Error(`not registered: ${k}`)
        return reg[k]
      },
    }
    return { port, container }
  }

  it("judges each store on its own cost data", async () => {
    const { container, port } = setup()
    const lines = [line(FLOOR)]
    expect(
      await checkCheckoutMarginFloor(container, { store: storeA, lines }, NOW)
    ).toBeNull()
    expect(
      await checkCheckoutMarginFloor(container, { store: storeB, lines }, NOW)
    ).toMatchObject({ reason: "below_margin_floor" })
    expect(port.opened).toHaveLength(1)
    expect(port.opened[0]).toMatchObject({
      kind: "price_changed",
      severity: "high",
      store_id: "acstore_b",
      subject_type: "variant",
      subject_id: "variant_1",
      reason_code: "margin_below_minimum",
      dedupe_key:
        "checkout_margin_floor:margin_below_minimum:acstore_b:variant_1",
    })
  })

  it("opens one owner exception for missing cost and keeps it deduplicated", async () => {
    const { container, port } = setup()
    const reg = container as { resolve: (k: string) => unknown }
    const failing: CostSource = {
      async derive() {
        throw new PricingError("cost_data_missing", 409, "no valid cost")
      },
    }
    const c = {
      resolve: (k: string) =>
        k === COST_SOURCE_KEY ? failing : reg.resolve(k),
    }
    for (let n = 0; n < 2; n++)
      expect(
        await checkCheckoutMarginFloor(
          c,
          { store: storeA, lines: [line(FLOOR * 10)] },
          NOW
        )
      ).toMatchObject({
        reason: "cost_data_missing",
        code: "cost_data_missing",
      })
    expect(port.opened).toHaveLength(1)
    expect(port.opened[0]).toMatchObject({
      reason_code: "cost_data_missing",
      recommended_action: "add_cost_data_or_unpublish_variant",
    })
    // Codes and ids only.
    expect(Object.keys(port.opened[0].evidence).sort()).toEqual(
      ["code", "floor_bp", "label", "margin_bp", "reason", "variant_id"].sort()
    )
  })

  it("checks nothing outside a store channel or on an empty cart", async () => {
    const { container, port } = setup()
    expect(
      await checkCheckoutMarginFloor(
        container,
        { store: null, lines: [line(1)] },
        NOW
      )
    ).toBeNull()
    expect(
      await checkCheckoutMarginFloor(
        container,
        { store: storeA, lines: [] },
        NOW
      )
    ).toBeNull()
    expect(port.opened).toHaveLength(0)
  })
})
