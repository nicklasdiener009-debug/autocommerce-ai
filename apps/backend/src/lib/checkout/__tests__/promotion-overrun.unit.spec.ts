import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import {
  PROMOTION_LIMIT_CART_FIELDS,
  PROMOTION_LIMIT_CODE,
  PROMOTION_LIMIT_MESSAGE,
  attributeBudgetIds,
  cartUsageActions,
  cartUsageContext,
  num,
  promotionLimitProblem,
  usageNeeds,
  type LimitPromotion,
  type UsageNeed,
} from "../promotion-limit"
import {
  OVERRUN_KV_PREFIX,
  containerReporter,
  grantRoom,
  honourPaidOverrun,
  installPromotionOverrunHonour,
  overrunCount,
  overrunNeeds,
  recordOverrun,
  type PromotionModuleLike,
} from "../promotion-overrun"

/**
 * B126-02 (decision F1) edge paths not covered by promotion-limit.unit.spec:
 * the budget grants, the alert record and reporter, and the counter reads.
 * B157-04: these files sit under the 100 % lib/checkout coverage gate.
 */

const LIMIT_ERROR = () =>
  new MedusaError(
    MedusaError.Types.NOT_ALLOWED,
    "Promotion usage exceeds the limit."
  )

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

const attrNeed = (over: Partial<UsageNeed> = {}): UsageNeed =>
  ({
    scope: "budget_attribute",
    promotion_id: "promo_1",
    budget_id: "b1",
    budget_type: "spend_by_attribute",
    attribute_value: "x@example.test",
    limit: 10,
    used: 8,
    add: 4,
    ...over,
  }) as UsageNeed

describe("promotion-limit helpers", () => {
  it("exports the documented refusal code and message", () => {
    expect(PROMOTION_LIMIT_CODE).toBe("promotion_limit_reached")
    expect(PROMOTION_LIMIT_MESSAGE).toMatch(/usage limit/)
  })

  it("num reads Medusa's BigNumber shapes", () => {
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

  it("lists each attribute budget once and skips other budgets", () => {
    const b = (id: string, type: string) => ({
      id: `p_${id}`,
      campaign: { budget: { id, type } },
    })
    expect(
      attributeBudgetIds([
        b("a", "use_by_attribute"),
        b("a", "use_by_attribute"),
        b("s", "spend_by_attribute"),
        b("u", "usage"),
        { id: "p_none", campaign: null },
        null as unknown as LimitPromotion,
      ])
    ).toEqual(["a", "s"])
  })

  it("reads every coded adjustment of items and shipping methods", () => {
    expect(PROMOTION_LIMIT_CART_FIELDS).toContain("items.adjustments.code")
    expect(
      cartUsageActions({
        items: [
          { adjustments: [{ code: "A", amount: 2 }, { amount: 1 }] },
          {},
          null,
        ],
        shipping_methods: [{ adjustments: [{ code: 7, amount: 1 }] }],
      })
    ).toEqual([
      { code: "A", amount: 2 },
      { code: "7", amount: 1 },
    ])
    expect(cartUsageActions(null)).toEqual([])
  })

  it("cartUsageContext tolerates a cart without customer or e-mail", () => {
    expect(cartUsageContext(undefined)).toEqual({
      customer_id: null,
      customer_email: null,
    })
  })

  it("promotionLimitProblem handles an empty cart and the default usage", () => {
    expect(promotionLimitProblem(undefined)).toBeNull()
    const budget = {
      id: "b1",
      type: "use_by_attribute",
      attribute: "customer_email",
      limit: 1,
    }
    const cart = {
      email: "x@example.test",
      promotions: [{ id: "p1", code: "A", campaign: { budget } }],
      items: [{ adjustments: [{ code: "A", amount: 1 }] }],
    }
    // Default attribute usage 0: the first use fits.
    expect(promotionLimitProblem(cart)).toBeNull()
    expect(promotionLimitProblem(cart, () => 1)).toMatchObject({
      scope: "budget_attribute",
      used: 1,
      add: 1,
    })
  })

  it("adds up one attribute budget shared by two promotions", () => {
    const budget = {
      id: "b1",
      type: "spend_by_attribute",
      attribute: "customer_id",
      limit: 10,
    }
    const needs = usageNeeds(
      [
        { id: "p1", code: "A", campaign: { budget } },
        { id: "p2", code: "B", campaign: { budget } },
      ],
      [
        { code: "A", amount: 3 },
        { code: "B", amount: 4 },
      ],
      { customer_id: "cus_1" },
      () => 2
    )
    expect(needs).toEqual([
      expect.objectContaining({
        scope: "budget_attribute",
        budget_id: "b1",
        used: 2,
        add: 7,
      }),
    ])
  })

  it("an attribute budget without attribute or context value adds no need", () => {
    const needs = usageNeeds(
      [
        {
          id: "p1",
          code: "A",
          campaign: {
            budget: { id: "b1", type: "use_by_attribute", limit: 1 },
          },
        },
      ],
      [{ code: "A", amount: 1 }],
      {},
      () => 5
    )
    expect(needs).toEqual([])
  })
})

describe("overrunNeeds", () => {
  it("no codes: no read at all", async () => {
    const svc = svcMock()
    expect(await overrunNeeds(svc, [], {})).toEqual([])
    expect(
      await overrunNeeds(svc, [null as never, { code: "", amount: 1 }], {})
    ).toEqual([])
    expect(svc.listPromotions).not.toHaveBeenCalled()
  })

  it("reads usage rows only for attribute budgets with a context value", async () => {
    const svc = svcMock({
      listPromotions: jest.fn(async () => [
        {
          id: "p1",
          code: "A",
          campaign: {
            budget: { id: "b_usage", type: "usage", attribute: "x", limit: 5 },
          },
        },
        {
          id: "p2",
          code: "B",
          campaign: {
            budget: {
              id: "b_attr",
              type: "use_by_attribute",
              attribute: "customer_id",
              limit: 1,
            },
          },
        },
        {
          id: "p3",
          code: "C",
          campaign: {
            budget: {
              id: "b_mail",
              type: "spend_by_attribute",
              attribute: "customer_email",
              limit: 1,
            },
          },
        },
      ]),
      listCampaignBudgetUsages: jest.fn(async () => [{ id: "u", used: null }]),
    })
    const needs = await overrunNeeds(
      svc,
      [
        { code: "A", amount: 1 },
        { code: "B", amount: 1 },
        { code: "C", amount: 1 },
      ],
      { customer_id: "cus_1" }
    )
    expect(svc.listCampaignBudgetUsages).toHaveBeenCalledTimes(1)
    expect(svc.listCampaignBudgetUsages).toHaveBeenCalledWith({
      budget_id: "b_attr",
      attribute_value: "cus_1",
    })
    // used null counts as 0: one use fits a limit of 1.
    expect(needs).toEqual([])
  })
})

describe("overrunNeeds defensive default", () => {
  it("an attribute budget the usage read skipped counts as unused", async () => {
    // The usage read and usageNeeds read the budget separately; if the
    // attribute only shows on the second read the usage defaults to 0.
    let reads = 0
    const budget = {
      id: "b1",
      type: "use_by_attribute",
      limit: 1,
      get attribute() {
        return reads++ === 0 ? null : "customer_id"
      },
    }
    const svc = svcMock({
      listPromotions: jest.fn(async () => [
        { id: "p1", code: "A", campaign: { budget } },
      ]),
    })
    expect(
      await overrunNeeds(svc, [{ code: "A", amount: 1 }], {
        customer_id: "cus_1",
      })
    ).toEqual([])
    expect(svc.listCampaignBudgetUsages).not.toHaveBeenCalled()
  })
})

describe("grantRoom", () => {
  it("raises a campaign budget to exactly used + add", async () => {
    const svc = svcMock()
    await grantRoom(svc, [
      {
        scope: "budget",
        promotion_id: "p1",
        budget_id: "b1",
        budget_type: "spend",
        limit: 100,
        used: 95,
        add: 12,
      },
    ])
    expect(svc.updateCampaignBudgets).toHaveBeenCalledWith([
      { id: "b1", limit: 107 },
    ])
    expect(svc.updatePromotions).not.toHaveBeenCalled()
  })

  it("one order bigger than the per-attribute limit raises it and clears the row", async () => {
    const svc = svcMock({
      listCampaignBudgetUsages: jest.fn(async () => [{ id: "u1", used: 3 }]),
    })
    await grantRoom(svc, [attrNeed({ limit: 10, add: 15 })])
    expect(svc.updateCampaignBudgets).toHaveBeenCalledWith([
      { id: "b1", limit: 15 },
    ])
    expect(svc.updateCampaignBudgetUsages).toHaveBeenCalledWith([
      { id: "u1", used: 0 },
    ])
  })

  it("without a usage row only the raise is needed", async () => {
    const svc = svcMock()
    await grantRoom(svc, [attrNeed({ limit: 10, add: 15 })])
    expect(svc.updateCampaignBudgets).toHaveBeenCalledWith([
      { id: "b1", limit: 15 },
    ])
    expect(svc.updateCampaignBudgetUsages).not.toHaveBeenCalled()
    // Within the limit and no row: nothing to lower.
    await grantRoom(svc, [attrNeed()])
    expect(svc.updateCampaignBudgetUsages).not.toHaveBeenCalled()
  })

  it("within the per-attribute limit lowers the row to limit - add", async () => {
    const svc = svcMock({
      listCampaignBudgetUsages: jest.fn(async () => [{ id: "u1", used: 8 }]),
    })
    await grantRoom(svc, [attrNeed()])
    expect(svc.updateCampaignBudgetUsages).toHaveBeenCalledWith([
      { id: "u1", used: 6 },
    ])
    expect(svc.updateCampaignBudgets).not.toHaveBeenCalled()
  })
})

describe("honourPaidOverrun retry", () => {
  it("retries without a grant when the room came back", async () => {
    const svc = svcMock()
    let calls = 0
    const report = jest.fn()
    const wrapped = honourPaidOverrun(
      async () => {
        if (++calls === 1) throw LIMIT_ERROR()
        return "ok"
      },
      () => report
    )
    await expect(
      wrapped.call(svc, undefined as never, undefined as never)
    ).resolves.toBe("ok")
    expect(calls).toBe(2)
    expect(report).not.toHaveBeenCalled()
    expect(svc.updatePromotions).not.toHaveBeenCalled()
  })
})

describe("overrun alert record", () => {
  function knexMock(rows: unknown = { rows: [{ n: 2 }] }) {
    return {
      raw: jest.fn(async (sql: string, _bindings?: unknown[]) =>
        /count/.test(sql) ? rows : undefined
      ),
    }
  }

  it("records one opaque row per overrun, never the attribute value", async () => {
    const knex = knexMock()
    await recordOverrun(knex, attrNeed(), 1000)
    const [sql, [id, value]] = knex.raw.mock.calls[0] as [string, string[]]
    expect(sql).toMatch(/insert into ops_alert_kv/)
    expect(id.startsWith(OVERRUN_KV_PREFIX)).toBe(true)
    expect(JSON.parse(value)).toMatchObject({
      at: 1000,
      scope: "budget_attribute",
      budget_id: "b1",
      limit: 10,
    })
    expect(value).not.toContain("x@example.test")
  })

  it("counts recent rows after pruning old ones", async () => {
    const knex = knexMock()
    expect(await overrunCount(knex, 0)).toBe(2)
    expect(knex.raw.mock.calls[0][0]).toMatch(/^delete from ops_alert_kv/)
    expect(knex.raw.mock.calls[1][1]).toEqual([
      `${OVERRUN_KV_PREFIX}%`,
      new Date(0).toISOString(),
    ])
    expect(await overrunCount(knexMock({ rows: [] }), 0)).toBe(0)
  })
})

describe("containerReporter", () => {
  const promoNeed: UsageNeed = {
    scope: "promotion",
    promotion_id: "p1",
    limit: 1,
    used: 1,
    add: 1,
  }

  function cradle(knex?: unknown) {
    const logger = { warn: jest.fn(), error: jest.fn() }
    return {
      logger,
      cradle: {
        [ContainerRegistrationKeys.LOGGER]: logger,
        [ContainerRegistrationKeys.PG_CONNECTION]: knex,
      },
    }
  }

  it("warns and records each overrun", async () => {
    const knex = { raw: jest.fn(async () => undefined) }
    const { logger, cradle: c } = cradle(knex)
    await containerReporter(c)([promoNeed])
    expect(logger.warn.mock.calls[0][0]).toContain("promotion.usage_overrun")
    expect(knex.raw).toHaveBeenCalledTimes(1)
    expect(logger.error).not.toHaveBeenCalled()
  })

  it("logs alert_failed when the record fails or there is no connection", async () => {
    const err = new TypeError("db down")
    const { logger, cradle: c } = cradle({
      raw: jest.fn(async () => {
        throw err
      }),
    })
    await expect(containerReporter(c)([promoNeed])).resolves.toBeUndefined()
    expect(logger.error.mock.calls[0][0]).toContain(
      "promotion.overrun_alert_failed"
    )
    expect(logger.error.mock.calls[0][0]).toContain("TypeError")

    const rejectsBare = cradle({
      raw: jest.fn(() => Promise.reject(undefined)),
    })
    await containerReporter(rejectsBare.cradle)([promoNeed])
    expect(rejectsBare.logger.error.mock.calls[0][0]).toContain("error")

    const none = cradle(undefined)
    await containerReporter(none.cradle)([promoNeed])
    expect(none.logger.error.mock.calls[0][0]).toContain("no_pg_connection")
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
    await containerReporter(throwing)([promoNeed])
    await containerReporter(undefined)([promoNeed])
    expect(warn).toHaveBeenCalledTimes(2)
    expect(error).toHaveBeenCalledTimes(2)
    warn.mockRestore()
    error.mockRestore()
  })
})

describe("installPromotionOverrunHonour", () => {
  it("reports through the instance's own container", async () => {
    const logger = { warn: jest.fn(), error: jest.fn() }
    const knex = { raw: jest.fn(async () => undefined) }
    let used = 1
    let limit = 1
    class Svc {
      __container__ = {
        [ContainerRegistrationKeys.LOGGER]: logger,
        [ContainerRegistrationKeys.PG_CONNECTION]: knex,
      }
      async listPromotions() {
        return [{ id: "p1", code: "A", limit, used }]
      }
      async updatePromotions(d: { limit: number }[]) {
        limit = d[0].limit
      }
      async registerUsage() {
        if (used + 1 > limit) throw LIMIT_ERROR()
        used += 1
      }
    }
    expect(installPromotionOverrunHonour(Svc)).toBe(true)
    // The patched method takes Medusa's (actions, context) arguments.
    await (new Svc() as any).registerUsage([{ code: "A", amount: 1 }], {})
    expect({ used, limit }).toEqual({ used: 2, limit: 2 })
    expect(logger.warn.mock.calls[0][0]).toContain("promotion.usage_overrun")
    expect(knex.raw).toHaveBeenCalledTimes(1)
    expect(installPromotionOverrunHonour(undefined as never)).toBe(false)
  })
})

describe("overrunNeeds held uses (B158-05)", () => {
  it("adds other live checkouts' held uses to the promotion's own count", async () => {
    const svc = svcMock({
      listPromotions: jest.fn(async () => [
        { id: "p1", code: "A", limit: 5, used: 3 },
        { id: "p2", limit: 1, used: 0 } as LimitPromotion,
      ]),
    })
    const held = new Map([["A", 2]])
    const needs = await overrunNeeds(svc, [{ code: "A", amount: 1 }], {}, held)
    expect(needs).toEqual([
      expect.objectContaining({
        scope: "promotion",
        promotion_id: "p1",
        used: 5,
      }),
    ])
    // One held use leaves the last one free.
    held.set("A", 1)
    expect(
      await overrunNeeds(svc, [{ code: "A", amount: 1 }], {}, held)
    ).toEqual([])
    // No entry for the code: nothing held.
    expect(
      await overrunNeeds(svc, [{ code: "A", amount: 1 }], {}, new Map())
    ).toEqual([])
  })
})
