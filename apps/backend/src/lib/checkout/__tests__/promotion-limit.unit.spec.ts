import { MedusaError } from "@medusajs/framework/utils"
import {
  attributeBudgetIds,
  cartUsageActions,
  cartUsageContext,
  num,
  PROMOTION_LIMIT_MESSAGE,
  isUsageLimitError,
  overrunEvidence,
  promotionLimitProblem,
  usageNeeds,
  type LimitPromotion,
} from "../promotion-limit"
import {
  MAX_GRANT_ATTEMPTS,
  grantRoom,
  honourPaidOverrun,
  installPromotionOverrunHonour,
  overrunNeeds,
  type PromotionModuleLike,
} from "../promotion-overrun"

const promo = (over: Partial<LimitPromotion> = {}): LimitPromotion => ({
  id: "promo_1",
  code: "TENOFF",
  limit: null,
  used: 0,
  campaign: null,
  ...over,
})

const cart = (promotions: LimitPromotion[], amount = 3) => ({
  email: "guest@example.test",
  customer: { id: "cus_1" },
  promotions,
  items: [{ adjustments: [{ code: "TENOFF", amount }] }],
  shipping_methods: [],
})

describe("promotion usage limit pre-check (B126-02)", () => {
  it("refuses a promotion whose limit is used up, allows the last use", () => {
    expect(promotionLimitProblem(cart([promo({ limit: 2, used: 1 })]))).toBe(
      null
    )
    expect(
      promotionLimitProblem(cart([promo({ limit: 2, used: 2 })]))
    ).toMatchObject({ scope: "promotion", limit: 2, used: 2, add: 1 })
  })

  it("ignores promotions without a limit and adjustments of other codes", () => {
    expect(promotionLimitProblem(cart([promo()]))).toBe(null)
    expect(
      promotionLimitProblem({
        ...cart([promo({ limit: 1, used: 1 })]),
        items: [{ adjustments: [{ code: "OTHER", amount: 1 }] }],
      })
    ).toBe(null)
  })

  it("counts a promotion with several adjustments once against its limit", () => {
    const c = {
      ...cart([promo({ limit: 1, used: 0 })]),
      items: [
        { adjustments: [{ code: "TENOFF", amount: 1 }] },
        { adjustments: [{ code: "TENOFF", amount: 2 }] },
      ],
    }
    expect(promotionLimitProblem(c)).toBe(null)
  })

  it("checks campaign usage and spend budgets", () => {
    const usage = promo({
      campaign: {
        id: "camp_1",
        budget: { id: "budg_1", type: "usage", limit: 5, used: 5 },
      },
    })
    expect(promotionLimitProblem(cart([usage]))).toMatchObject({
      scope: "budget",
      budget_type: "usage",
    })
    const spend = (used: number) =>
      promo({
        campaign: {
          id: "camp_1",
          budget: { id: "budg_2", type: "spend", limit: 100, used },
        },
      })
    expect(promotionLimitProblem(cart([spend(97)], 3))).toBe(null)
    expect(promotionLimitProblem(cart([spend(97.5)], 3))).toMatchObject({
      scope: "budget",
      budget_type: "spend",
      add: 3,
    })
  })

  it("checks a per-customer budget against that customer's own usage", () => {
    const p = promo({
      campaign: {
        id: "camp_1",
        budget: {
          id: "budg_3",
          type: "use_by_attribute",
          attribute: "customer_email",
          limit: 1,
          used: 40,
        },
      },
    })
    expect(promotionLimitProblem(cart([p]), () => 0)).toBe(null)
    const full = promotionLimitProblem(cart([p]), (id, value) =>
      id === "budg_3" && value === "guest@example.test" ? 1 : 0
    )
    expect(full).toMatchObject({ scope: "budget_attribute", used: 1 })
    // The attribute value (an e-mail) never reaches logs or alerts.
    expect(JSON.stringify(overrunEvidence(full!))).not.toContain("@")
  })

  it("treats a budget limit of 0 or null as no limit, like Medusa", () => {
    const p = (limit: unknown) =>
      promo({
        campaign: {
          id: "c",
          budget: { id: "b", type: "usage", limit, used: 9 },
        },
      })
    expect(promotionLimitProblem(cart([p(null)]))).toBe(null)
    expect(promotionLimitProblem(cart([p(0)]))).toBe(null)
  })

  it("adds up a budget shared by two promotions of one campaign", () => {
    const budget = { id: "b", type: "usage", limit: 3, used: 2 }
    const a = promo({ id: "p_a", code: "A", campaign: { id: "c", budget } })
    const b = promo({ id: "p_b", code: "B", campaign: { id: "c", budget } })
    const needs = usageNeeds(
      [a, b],
      [
        { code: "A", amount: 1 },
        { code: "B", amount: 1 },
      ],
      {},
      () => 0
    )
    expect(needs).toHaveLength(1)
    expect(needs[0]).toMatchObject({ used: 2, add: 2, limit: 3 })
  })
})

describe("isUsageLimitError", () => {
  it("matches only Medusa's two usage-limit refusals", () => {
    const na = (m: string) => new MedusaError(MedusaError.Types.NOT_ALLOWED, m)
    expect(isUsageLimitError(na("Promotion usage exceeds the limit."))).toBe(
      true
    )
    expect(
      isUsageLimitError(na("Promotion usage exceeds the budget limit."))
    ).toBe(true)
    expect(isUsageLimitError(na("Promotion X is not active."))).toBe(false)
    expect(
      isUsageLimitError(
        new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Promotion usage exceeds the limit."
        )
      )
    ).toBe(false)
    expect(isUsageLimitError(new Error("boom"))).toBe(false)
    expect(isUsageLimitError(null)).toBe(false)
  })
})

/** In-memory promotion module with Medusa's limit rule. */
function fakeModule(start: { limit: number; used: number }) {
  const state = { ...start, attrRows: [] as { id: string; used: number }[] }
  const calls: string[] = []
  const svc: PromotionModuleLike & { register: () => Promise<void> } = {
    async listPromotions() {
      return [promo({ limit: state.limit, used: state.used })]
    },
    async updatePromotions(d) {
      calls.push(`limit:${d[0].limit}`)
      state.limit = d[0].limit
    },
    async updateCampaignBudgets(d) {
      calls.push(`budget:${d[0].limit}`)
    },
    async listCampaignBudgetUsages() {
      return state.attrRows
    },
    async updateCampaignBudgetUsages(d) {
      calls.push(`usage:${d[0].used}`)
    },
    async register() {
      if (state.used + 1 > state.limit) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Promotion usage exceeds the limit."
        )
      }
      state.used += 1
    },
  }
  return { svc, state, calls }
}

describe("honourPaidOverrun (decision F1)", () => {
  const actions = [{ code: "TENOFF", amount: 3 }]

  it("raises the limit by exactly the missing use, reports it and registers", async () => {
    const { svc, state, calls } = fakeModule({ limit: 1, used: 1 })
    const reported: unknown[] = []
    const wrapped = honourPaidOverrun(
      async function (this: any) {
        return this.register()
      },
      () => async (needs) => {
        reported.push(...needs)
      }
    )
    await wrapped.call(svc, actions, { customer_email: "x@example.test" })
    expect(state).toMatchObject({ limit: 2, used: 2 })
    expect(calls).toEqual(["limit:2"])
    expect(reported).toEqual([
      expect.objectContaining({ scope: "promotion", limit: 1, used: 1 }),
    ])
  })

  it("passes a registration with room straight through, with no alert", async () => {
    const { svc, state, calls } = fakeModule({ limit: 2, used: 1 })
    const report = jest.fn()
    const wrapped = honourPaidOverrun(
      async function (this: any) {
        return this.register()
      },
      () => report
    )
    await wrapped.call(svc, actions, {})
    expect(state.used).toBe(2)
    expect(calls).toEqual([])
    expect(report).not.toHaveBeenCalled()
  })

  it("rethrows other errors and refusals inside a caller's transaction", async () => {
    const { svc } = fakeModule({ limit: 1, used: 1 })
    const other = honourPaidOverrun(
      async () => {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Promotion X is not active."
        )
      },
      () => jest.fn()
    )
    await expect(other.call(svc, actions, {})).rejects.toThrow("not active")
    const inTx = honourPaidOverrun(
      async function (this: any) {
        return this.register()
      },
      () => jest.fn()
    )
    await expect(
      inTx.call(svc, actions, {}, { transactionManager: {} })
    ).rejects.toThrow("exceeds the limit")
  })

  it("gives up after a bounded number of attempts", async () => {
    const { svc } = fakeModule({ limit: 1, used: 1 })
    let calls = 0
    const wrapped = honourPaidOverrun(
      async () => {
        calls++
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Promotion usage exceeds the limit."
        )
      },
      () => async () => {}
    )
    await expect(wrapped.call(svc, actions, {})).rejects.toThrow()
    expect(calls).toBe(MAX_GRANT_ATTEMPTS)
  })

  it("serves two racing last-use completions: both register, limit ends at usage", async () => {
    const { svc, state } = fakeModule({ limit: 1, used: 0 })
    const wrapped = honourPaidOverrun(
      async function (this: any) {
        await new Promise((r) => setImmediate(r))
        return this.register()
      },
      () => async () => {}
    )
    await Promise.all([
      wrapped.call(svc, actions, {}),
      wrapped.call(svc, actions, {}),
    ])
    expect(state).toMatchObject({ used: 2, limit: 2 })
  })

  it("installs once on a service class", () => {
    class Svc {
      async registerUsage() {
        return "ok"
      }
    }
    const first = Svc.prototype.registerUsage
    expect(installPromotionOverrunHonour(Svc)).toBe(true)
    const wrapped = Svc.prototype.registerUsage
    expect(wrapped).not.toBe(first)
    expect(installPromotionOverrunHonour(Svc)).toBe(true)
    expect(Svc.prototype.registerUsage).toBe(wrapped)
    expect(installPromotionOverrunHonour(class {})).toBe(false)
  })
})

describe("grantRoom for per-attribute budgets", () => {
  it("lowers only this customer's usage row, never the shared limit", async () => {
    const { svc, state, calls } = fakeModule({ limit: 9, used: 0 })
    state.attrRows = [{ id: "usage_1", used: 1 }]
    await grantRoom(svc, [
      {
        scope: "budget_attribute",
        promotion_id: "promo_1",
        budget_id: "b",
        budget_type: "use_by_attribute",
        attribute_value: "x@example.test",
        limit: 1,
        used: 1,
        add: 1,
      },
    ])
    expect(calls).toEqual(["usage:0"])
  })

  it("overrunNeeds reads the attribute usage fresh", async () => {
    const svc: PromotionModuleLike = {
      listPromotions: async () => [
        promo({
          campaign: {
            id: "c",
            budget: {
              id: "b",
              type: "use_by_attribute",
              attribute: "customer_email",
              limit: 1,
              used: 1,
            },
          },
        }),
      ],
      listCampaignBudgetUsages: async (f) =>
        f.attribute_value === "x@example.test" ? [{ id: "u", used: 1 }] : [],
      updatePromotions: jest.fn(),
      updateCampaignBudgets: jest.fn(),
      updateCampaignBudgetUsages: jest.fn(),
    }
    const a = [{ code: "TENOFF", amount: 1 }]
    expect(
      await overrunNeeds(svc, a, { customer_email: "x@example.test" })
    ).toHaveLength(1)
    expect(
      await overrunNeeds(svc, a, { customer_email: "y@example.test" })
    ).toHaveLength(0)
  })
})

describe("promotion inputs and campaign aggregation", () => {
  it("normalises stored counters and Medusa decimal representations", () => {
    expect(
      [
        null,
        undefined,
        "3",
        { numeric: 4 },
        { value: "5" },
        { toJSON: () => "6" },
        { valueOf: () => 7 },
      ].map(num)
    ).toEqual([0, 0, 3, 4, 5, 6, 7])
    expect(PROMOTION_LIMIT_MESSAGE).toContain("remove it")
  })
  it("ignores incomplete carts, missing codes and unrelated budget types", () => {
    expect(cartUsageContext({ email: "g@example.test" })).toEqual({
      customer_email: "g@example.test",
      customer_id: null,
    })
    expect(promotionLimitProblem(undefined)).toBeNull()
    expect(
      cartUsageActions({ items: [null, {}, { adjustments: [null, {}] }] })
    ).toEqual([])
    const promos = ["future", "spend_by_attribute"].map((type) =>
      promo({ code: type, campaign: { budget: { id: type, type, limit: 1 } } })
    )
    expect(
      usageNeeds(
        promos,
        [
          ...promos.map((p) => ({ code: p.code!, amount: 2 })),
          { code: "", amount: 1 },
        ],
        {},
        jest.fn()
      )
    ).toEqual([])
  })
  it("combines item and shipping spend per customer and looks up one usage", () => {
    const budget = {
      id: "b",
      type: "spend_by_attribute",
      limit: 6,
      attribute: "customer_id",
    }
    const promotions = ["A", "B"].map((code) =>
      promo({ code, id: code, campaign: { budget } })
    )
    const c = {
      ...cart(promotions),
      items: [{ adjustments: [{ code: "A", amount: "2" }] }],
      shipping_methods: [{ adjustments: [{ code: "B", amount: 3 }] }],
    }
    expect(promotionLimitProblem(c)).toBeNull()
    const lookup = jest.fn().mockReturnValue(2)
    expect(promotionLimitProblem(c, lookup)).toMatchObject({
      scope: "budget_attribute",
      add: 5,
      used: 2,
      limit: 6,
    })
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledWith("b", "cus_1")
    expect(
      attributeBudgetIds([
        ...promotions,
        promo(),
        promo({ campaign: { budget: { id: "u", type: "use_by_attribute" } } }),
        promo({ campaign: { budget: { id: "s", type: "usage" } } }),
      ])
    ).toEqual(["b", "u"])
  })
})
