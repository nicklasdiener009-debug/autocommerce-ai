import {
  PROMOTION_LIMIT_CODE,
  PROMOTION_LIMIT_MESSAGE,
  attributeBudgetIds,
  cartUsageActions,
  cartUsageContext,
  num,
  overrunEvidence,
  promotionLimitProblem,
  usageNeeds,
  type LimitPromotion,
} from "../promotion-limit"

/**
 * B156-09: the remaining branches of the B126-02 helpers (coverage
 * thresholds for src/lib/checkout on the merged tree).
 */

const attrPromo = (
  id: string,
  type: string,
  attribute: string | null,
  limit: unknown = 2
): LimitPromotion => ({
  id,
  code: id.toUpperCase(),
  campaign: {
    id: "camp_1",
    budget: { id: "bud_attr", type, limit, attribute },
  },
})

describe("promotion-limit helpers (B156-09)", () => {
  it("exposes a stable refusal code and a customer-readable message", () => {
    expect(PROMOTION_LIMIT_CODE).toBe("promotion_limit_reached")
    expect(PROMOTION_LIMIT_MESSAGE).toMatch(/usage limit/)
  })

  it("num reads every number shape Medusa returns", () => {
    expect(num(null)).toBe(0)
    expect(num(undefined)).toBe(0)
    expect(num(3)).toBe(3)
    expect(num("2.5")).toBe(2.5)
    expect(num({ numeric: 4 })).toBe(4)
    expect(num({ value: "5" })).toBe(5)
    expect(num({ toJSON: () => "6" })).toBe(6)
    expect(num({})).toBeNaN()
    expect(num(true)).toBe(1)
  })

  it("per-attribute budgets: shared key adds up, a missing attribute or value adds nothing", () => {
    const a = attrPromo("p_a", "use_by_attribute", "customer_email")
    const b = attrPromo("p_b", "use_by_attribute", "customer_email")
    const needs = usageNeeds(
      [a, b],
      [
        { code: "P_A", amount: 1 },
        { code: "P_B", amount: 1 },
      ],
      { customer_email: "x@example.test" },
      () => 1
    )
    expect(needs).toHaveLength(1)
    expect(needs[0]).toMatchObject({
      scope: "budget_attribute",
      used: 1,
      add: 2,
      limit: 2,
    })
    expect(
      usageNeeds(
        [attrPromo("p_c", "spend_by_attribute", null)],
        [{ code: "P_C", amount: 10 }],
        { customer_email: "x@example.test" },
        () => 0
      )
    ).toEqual([])
    expect(
      usageNeeds(
        [attrPromo("p_d", "spend_by_attribute", "customer_id")],
        [{ code: "P_D", amount: 10 }],
        { customer_id: null },
        () => 0
      )
    ).toEqual([])
  })

  it("an unknown budget type adds no need", () => {
    expect(
      usageNeeds(
        [attrPromo("p_e", "something_new", "customer_id")],
        [{ code: "P_E", amount: 1 }],
        { customer_id: "cus_1" },
        () => 0
      )
    ).toEqual([])
  })

  it("cartUsageActions and cartUsageContext tolerate missing parts", () => {
    expect(cartUsageActions(null)).toEqual([])
    expect(
      cartUsageActions({
        items: [
          {},
          { adjustments: [{ code: null }, { code: "X", amount: 2 }] },
        ],
        shipping_methods: [{ adjustments: [{ code: "S", amount: 1 }] }],
      })
    ).toEqual([
      { code: "X", amount: 2 },
      { code: "S", amount: 1 },
    ])
    expect(cartUsageContext(null)).toEqual({
      customer_id: null,
      customer_email: null,
    })
    expect(
      cartUsageContext({ customer: { id: "cus_1" }, email: "a@b.test" })
    ).toEqual({ customer_id: "cus_1", customer_email: "a@b.test" })
  })

  it("attributeBudgetIds lists each attribute budget once", () => {
    expect(
      attributeBudgetIds([
        attrPromo("p_a", "use_by_attribute", "customer_id"),
        attrPromo("p_b", "spend_by_attribute", "customer_id"),
        { id: "p_c", campaign: { budget: { id: "bud_u", type: "usage" } } },
        { id: "p_d", campaign: null },
        null as never,
      ])
    ).toEqual(["bud_attr"])
  })

  it("promotionLimitProblem: default usage lookup, null cart, and the evidence view", () => {
    expect(promotionLimitProblem(null)).toBeNull()
    const cart = {
      email: "a@b.test",
      promotions: [attrPromo("p_a", "use_by_attribute", "customer_email", 1)],
      items: [{ adjustments: [{ code: "P_A", amount: 1 }] }],
    }
    // Default lookup counts 0 earlier uses: one use fits a limit of 1.
    expect(promotionLimitProblem(cart)).toBeNull()
    const full = promotionLimitProblem(cart, () => 1)
    expect(full).not.toBeNull()
    const ev = overrunEvidence(full!)
    expect(ev).toMatchObject({
      scope: "budget_attribute",
      budget_id: "bud_attr",
      budget_type: "use_by_attribute",
    })
    expect(JSON.stringify(ev)).not.toContain("a@b.test")
    expect(
      overrunEvidence({
        scope: "promotion",
        promotion_id: "p",
        limit: 1,
        used: 1,
        add: 1,
      })
    ).toMatchObject({ budget_id: undefined, budget_type: undefined })
  })
})
