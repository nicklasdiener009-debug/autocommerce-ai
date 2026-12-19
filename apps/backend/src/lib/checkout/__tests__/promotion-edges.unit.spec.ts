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
  type UsageNeed,
} from "../promotion-limit"
import { MedusaError } from "@medusajs/framework/utils"
import {
  OVERRUN_KV_PREFIX,
  honourPaidOverrun,
  containerReporter,
  grantRoom,
  installPromotionOverrunHonour,
  overrunCount,
  overrunNeeds,
  recordOverrun,
  type PromotionModuleLike,
} from "../promotion-overrun"

/** B126-02 edge cases: value forms, budgets by attribute, the alert reporter. */

const attrBudget = (over: Record<string, unknown> = {}) => ({
  id: "b_attr",
  type: "spend_by_attribute",
  attribute: "customer_email",
  limit: 10,
  used: 0,
  ...over,
})
const promo = (over: Partial<LimitPromotion> = {}): LimitPromotion => ({
  id: "promo_1",
  code: "TENOFF",
  limit: null,
  used: 0,
  campaign: null,
  ...over,
})
const need = (over: Partial<UsageNeed> = {}) =>
  ({
    scope: "promotion",
    promotion_id: "promo_1",
    limit: 1,
    used: 1,
    add: 1,
    ...over,
  }) as UsageNeed

describe("promotion-limit helpers", () => {
  it("exposes the refusal code and message", () => {
    expect(PROMOTION_LIMIT_CODE).toBe("promotion_limit_reached")
    expect(typeof PROMOTION_LIMIT_MESSAGE).toBe("string")
  })

  it("num reads every value form Medusa hands out", () => {
    expect(num(null)).toBe(0)
    expect(num(undefined)).toBe(0)
    expect(num(2)).toBe(2)
    expect(num("2.5")).toBe(2.5)
    expect(num({ numeric: 3 })).toBe(3)
    expect(num({ value: "4" })).toBe(4)
    expect(num({ toJSON: () => "5" })).toBe(5)
    expect(num({})).toBeNaN()
    expect(num(true)).toBe(1)
  })

  it("reads adjustments of lines and shipping, skipping empty ones", () => {
    expect(cartUsageActions(null)).toEqual([])
    expect(
      cartUsageActions({
        items: [null, { adjustments: [null, { code: "A", amount: 1 }] }],
        shipping_methods: [{ adjustments: [{ code: "B", amount: 2 }] }, {}],
      })
    ).toEqual([
      { code: "A", amount: 1 },
      { code: "B", amount: 2 },
    ])
  })

  it("builds the registration context with or without a customer", () => {
    expect(cartUsageContext(null)).toEqual({
      customer_id: null,
      customer_email: null,
    })
    expect(cartUsageContext({ customer: { id: "c" }, email: "e" })).toEqual({
      customer_id: "c",
      customer_email: "e",
    })
  })

  it("lists each attribute budget once", () => {
    const withBudget = (b: unknown) =>
      promo({ campaign: { id: "c", budget: b as never } })
    expect(
      attributeBudgetIds([
        promo(),
        withBudget(null),
        withBudget({ id: "b_usage", type: "usage" }),
        withBudget(attrBudget()),
        withBudget(attrBudget()),
        withBudget(attrBudget({ id: "b2", type: "use_by_attribute" })),
      ])
    ).toEqual(["b_attr", "b2"])
  })

  it("adds up spend per attribute value and skips a missing value", () => {
    const p = (id: string, code: string) =>
      promo({
        id,
        code,
        campaign: { id: "c", budget: attrBudget() },
      })
    const promos = [p("p1", "A"), p("p2", "B")]
    const actions = [
      { code: "A", amount: 4 },
      { code: "B", amount: 7 },
    ]
    const needs = usageNeeds(
      promos,
      actions,
      { customer_email: "x@example.test" },
      () => 0
    )
    expect(needs).toEqual([
      expect.objectContaining({
        scope: "budget_attribute",
        budget_id: "b_attr",
        add: 11,
        used: 0,
        limit: 10,
      }),
    ])
    expect(
      usageNeeds(promos, actions, { customer_email: null }, () => 0)
    ).toEqual([])
  })

  it("a cart without promotions has no problem", () => {
    expect(promotionLimitProblem({})).toBe(null)
    expect(promotionLimitProblem(null)).toBe(null)
  })

  it("evidence carries ids and numbers, never the attribute value", () => {
    expect(overrunEvidence(need())).toEqual({
      scope: "promotion",
      promotion_id: "promo_1",
      budget_id: undefined,
      budget_type: undefined,
      limit: 1,
      used: 1,
      add: 1,
    })
    const e = overrunEvidence(
      need({
        scope: "budget_attribute",
        budget_id: "b",
        budget_type: "use_by_attribute",
        attribute_value: "x@example.test",
      } as never)
    )
    expect(e).toMatchObject({ budget_id: "b", budget_type: "use_by_attribute" })
    expect(JSON.stringify(e)).not.toContain("example.test")
  })
})

function svcMock(over: Partial<PromotionModuleLike> = {}) {
  return {
    listPromotions: jest.fn(async () => [] as LimitPromotion[]),
    updatePromotions: jest.fn(async () => undefined),
    updateCampaignBudgets: jest.fn(async () => undefined),
    listCampaignBudgetUsages: jest.fn(
      async () => [] as { id: string; used?: unknown }[]
    ),
    updateCampaignBudgetUsages: jest.fn(async () => undefined),
    ...over,
  }
}

describe("overrunNeeds and grantRoom edges", () => {
  it("does not read promotions for actions without a code", async () => {
    const svc = svcMock()
    expect(await overrunNeeds(svc, [{ code: "", amount: 1 }], {})).toEqual([])
    expect(svc.listPromotions).not.toHaveBeenCalled()
  })

  it("skips budgets that are not per attribute or have no value", async () => {
    const svc = svcMock({
      listPromotions: jest.fn(async () => [
        promo({ code: "A" }),
        promo({
          code: "B",
          campaign: { id: "c", budget: attrBudget({ type: "usage" }) },
        }),
        promo({ code: "C", campaign: { id: "c", budget: attrBudget() } }),
      ]),
    })
    const actions = ["A", "B", "C"].map((code) => ({ code, amount: 1 }))
    await overrunNeeds(svc, actions, { customer_email: null })
    expect(svc.listCampaignBudgetUsages).not.toHaveBeenCalled()
    await overrunNeeds(svc, actions, { customer_email: "x@example.test" })
    expect(svc.listCampaignBudgetUsages).toHaveBeenCalledTimes(1)
  })

  it("raises a campaign budget by exactly the missing room", async () => {
    const svc = svcMock()
    await grantRoom(svc, [
      need({
        scope: "budget",
        budget_id: "b",
        budget_type: "spend",
        limit: 10,
        used: 9,
        add: 4,
      } as never),
    ])
    expect(svc.updateCampaignBudgets).toHaveBeenCalledWith([
      { id: "b", limit: 13 },
    ])
  })

  it("an order larger than a per-attribute limit raises it and resets the row", async () => {
    const attr = (over = {}) =>
      need({
        scope: "budget_attribute",
        budget_id: "b",
        budget_type: "spend_by_attribute",
        attribute_value: "x@example.test",
        limit: 5,
        used: 0,
        add: 8,
        ...over,
      } as never)
    const withRow = svcMock({
      listCampaignBudgetUsages: jest.fn(async () => [{ id: "u1", used: 2 }]),
    })
    await grantRoom(withRow, [attr()])
    expect(withRow.updateCampaignBudgets).toHaveBeenCalledWith([
      { id: "b", limit: 8 },
    ])
    expect(withRow.updateCampaignBudgetUsages).toHaveBeenCalledWith([
      { id: "u1", used: 0 },
    ])
    const noRow = svcMock()
    await grantRoom(noRow, [attr()])
    expect(noRow.updateCampaignBudgets).toHaveBeenCalledTimes(1)
    expect(noRow.updateCampaignBudgetUsages).not.toHaveBeenCalled()
    await grantRoom(noRow, [attr({ add: 1 })])
    expect(noRow.updateCampaignBudgetUsages).not.toHaveBeenCalled()
  })
})

describe("overrun alert rows and reporter", () => {
  const knexMock = (rows: unknown = { rows: [{ n: 3 }] }) => ({
    raw: jest.fn(async (sql: string) =>
      sql.startsWith("select") ? rows : undefined
    ),
  })

  it("records one opaque row per overrun", async () => {
    const knex = knexMock()
    await recordOverrun(
      knex as never,
      need({
        scope: "budget_attribute",
        budget_id: "b",
        budget_type: "use_by_attribute",
        attribute_value: "x@example.test",
      } as never),
      1000
    )
    const [sql, [id, json]] = knex.raw.mock.calls[0] as unknown as [
      string,
      [string, string],
    ]
    expect(sql).toContain("insert into ops_alert_kv")
    expect(id.startsWith(OVERRUN_KV_PREFIX)).toBe(true)
    expect(JSON.parse(json)).toMatchObject({ at: 1000, budget_id: "b" })
    expect(json).not.toContain("example.test")
  })

  it("prunes old rows and counts recent ones", async () => {
    expect(await overrunCount(knexMock() as never, 0)).toBe(3)
    expect(await overrunCount(knexMock({ rows: [] }) as never, 0)).toBe(0)
  })

  it("logs each overrun and writes the alert row", async () => {
    const logger = { warn: jest.fn(), error: jest.fn() }
    const knex = knexMock()
    await containerReporter({ logger, __pg_connection__: knex })([need()])
    expect(String(logger.warn.mock.calls[0][0])).toContain(
      "promotion.usage_overrun"
    )
    expect(knex.raw).toHaveBeenCalledTimes(1)
    expect(logger.error).not.toHaveBeenCalled()
  })

  it("never throws: no connection or a failed write logs alert_failed", async () => {
    const logger = { warn: jest.fn(), error: jest.fn() }
    await containerReporter({ logger })([need()])
    expect(String(logger.error.mock.calls[0][0])).toContain(
      "reason=no_pg_connection"
    )
    const failing = {
      raw: jest.fn(async () => Promise.reject(new TypeError("x"))),
    }
    await containerReporter({ logger, __pg_connection__: failing })([need()])
    expect(String(logger.error.mock.calls[1][0])).toContain("reason=TypeError")
    const silent = { raw: jest.fn(async () => Promise.reject(undefined)) }
    await containerReporter({ logger, __pg_connection__: silent })([need()])
    expect(String(logger.error.mock.calls[2][0])).toContain("reason=error")
  })

  it("falls back to console when the container cannot resolve", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {})
    const error = jest.spyOn(console, "error").mockImplementation(() => {})
    const throwing = new Proxy(
      {},
      {
        get() {
          throw new Error("not registered")
        },
      }
    )
    await containerReporter(throwing)([need()])
    await containerReporter(undefined)([need()])
    expect(warn).toHaveBeenCalledTimes(2)
    expect(error).toHaveBeenCalledTimes(2)
    warn.mockRestore()
    error.mockRestore()
  })

  it("does not install on a missing class", () => {
    expect(installPromotionOverrunHonour(undefined as never)).toBe(false)
  })
})

describe("remaining defensive paths", () => {
  const limitError = () =>
    new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Promotion usage exceeds the limit."
    )

  it("an attribute budget without an attribute needs nothing", () => {
    const p = promo({
      campaign: { id: "c", budget: attrBudget({ attribute: null }) },
    })
    expect(
      usageNeeds([p], [{ code: "TENOFF", amount: 1 }], {}, () => 0)
    ).toEqual([])
  })

  it("the pre-check counts no earlier attribute usage by default", () => {
    const cart = {
      email: "x@example.test",
      promotions: [
        promo({
          campaign: {
            id: "c",
            budget: attrBudget({ attribute: "customer_email", limit: 2 }),
          },
        }),
      ],
      items: [{ adjustments: [{ code: "TENOFF", amount: 3 }] }],
    }
    expect(promotionLimitProblem(cart)).toMatchObject({
      scope: "budget_attribute",
      used: 0,
      add: 3,
    })
  })

  it("an attribute budget that appears between reads counts as unused", async () => {
    let reads = 0
    const p = promo()
    Object.defineProperty(p, "campaign", {
      get: () =>
        reads++ === 0 ? null : { id: "c", budget: attrBudget({ limit: 1 }) },
    })
    const svc = svcMock({ listPromotions: jest.fn(async () => [p]) })
    const needs = await overrunNeeds(svc, [{ code: "TENOFF", amount: 2 }], {
      customer_email: "x@example.test",
    })
    expect(needs).toEqual([expect.objectContaining({ used: 0, add: 2 })])
    expect(svc.listCampaignBudgetUsages).not.toHaveBeenCalled()
  })

  it("retries a refusal with no actions or context and no overrun left", async () => {
    let calls = 0
    const original = jest.fn(async () => {
      if (calls++ === 0) throw limitError()
      return "ok"
    })
    const svc = svcMock()
    const wrapped = honourPaidOverrun(original, () => async () => undefined)
    await expect(
      wrapped.call(svc, undefined as never, undefined as never)
    ).resolves.toBe("ok")
    expect(original).toHaveBeenCalledTimes(2)
  })

  it("the installed wrapper reports through the instance's container", async () => {
    const logger = { warn: jest.fn(), error: jest.fn() }
    const state = { limit: 1, used: 1 }
    class Svc {
      __container__ = { logger }
      async listPromotions() {
        return [promo({ limit: state.limit, used: state.used })]
      }
      async updatePromotions(d: { limit: number }[]) {
        state.limit = d[0].limit
      }
      async registerUsage() {
        if (state.used + 1 > state.limit) throw limitError()
        state.used += 1
      }
    }
    expect(installPromotionOverrunHonour(Svc)).toBe(true)
    const register = Svc.prototype.registerUsage as unknown as (
      actions: unknown,
      context: unknown
    ) => Promise<unknown>
    await register.call(new Svc(), [{ code: "TENOFF", amount: 1 }], {})
    expect(state).toEqual({ limit: 2, used: 2 })
    expect(String(logger.warn.mock.calls[0][0])).toContain(
      "promotion.usage_overrun"
    )
  })
})
