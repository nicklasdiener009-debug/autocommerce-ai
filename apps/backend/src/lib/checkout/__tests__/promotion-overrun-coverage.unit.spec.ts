import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  OVERRUN_KV_PREFIX,
  containerReporter,
  grantRoom,
  installPromotionOverrunHonour,
  overrunCount,
  overrunNeeds,
  recordOverrun,
  type PromotionModuleLike,
} from "../promotion-overrun"

/**
 * B156-09: remaining branches of the B126-02 overrun honour (budget grants,
 * the per-attribute raise, the alert rows and the container reporter).
 */

function svcOf(over: Partial<PromotionModuleLike> = {}) {
  const calls: unknown[] = []
  const svc: PromotionModuleLike = {
    listPromotions: async () => [],
    updatePromotions: async (d) => void calls.push(["promo", d]),
    updateCampaignBudgets: async (d) => void calls.push(["budget", d]),
    listCampaignBudgetUsages: async () => [],
    updateCampaignBudgetUsages: async (d) => void calls.push(["usage", d]),
    ...over,
  }
  return { svc, calls }
}

const promoNeed = {
  scope: "promotion" as const,
  promotion_id: "promo_1",
  limit: 2,
  used: 2,
  add: 1,
}

describe("promotion overrun helpers (B156-09)", () => {
  it("overrunNeeds skips non-attribute budgets and reads only attribute usage", async () => {
    const { svc } = svcOf({
      listPromotions: async () => [
        {
          id: "p_u",
          code: "USAGE",
          campaign: {
            budget: {
              id: "b_u",
              type: "usage",
              limit: 1,
              used: 1,
              attribute: "customer_id",
            },
          },
        },
      ],
    })
    const needs = await overrunNeeds(svc, [{ code: "USAGE", amount: 1 }], {
      customer_id: "cus_1",
    })
    expect(needs).toEqual([
      expect.objectContaining({
        scope: "budget",
        budget_id: "b_u",
        used: 1,
        add: 1,
      }),
    ])
    expect(await overrunNeeds(svc, [{ code: "", amount: 1 }], {})).toEqual([])
  })

  it("grantRoom raises a campaign budget by exactly the missing room", async () => {
    const { svc, calls } = svcOf()
    await grantRoom(svc, [
      {
        scope: "budget",
        promotion_id: "p",
        budget_id: "b_1",
        budget_type: "spend",
        limit: 100,
        used: 90,
        add: 20,
      },
    ])
    expect(calls).toEqual([["budget", [{ id: "b_1", limit: 110 }]]])
  })

  it("grantRoom: one order bigger than a per-attribute limit raises it and resets the row", async () => {
    const need = {
      scope: "budget_attribute" as const,
      promotion_id: "p",
      budget_id: "b_a",
      budget_type: "spend_by_attribute" as const,
      attribute_value: "cus_1",
      limit: 10,
      used: 0,
      add: 25,
    }
    const withRow = svcOf({
      listCampaignBudgetUsages: async () => [{ id: "u_1", used: 5 }],
    })
    await grantRoom(withRow.svc, [need])
    expect(withRow.calls).toEqual([
      ["budget", [{ id: "b_a", limit: 25 }]],
      ["usage", [{ id: "u_1", used: 0 }]],
    ])
    const noRow = svcOf()
    await grantRoom(noRow.svc, [need])
    expect(noRow.calls).toEqual([["budget", [{ id: "b_a", limit: 25 }]]])
    const small = svcOf()
    await grantRoom(small.svc, [{ ...need, add: 1 }])
    expect(small.calls).toEqual([])
  })

  it("recordOverrun and overrunCount write and count prefixed rows only", async () => {
    const raw = jest.fn(async (sql: string) =>
      sql.startsWith("select") ? { rows: [{ n: 3 }] } : {}
    )
    await recordOverrun({ raw }, promoNeed, 123)
    const [sql, [id, value]] = raw.mock.calls[0] as unknown as [
      string,
      [string, string],
    ]
    expect(sql).toMatch(/insert into ops_alert_kv/)
    expect(id.startsWith(OVERRUN_KV_PREFIX)).toBe(true)
    expect(JSON.parse(value)).toMatchObject({
      at: 123,
      promotion_id: "promo_1",
    })
    expect(await overrunCount({ raw }, 0)).toBe(3)
    expect(raw.mock.calls[1][0]).toMatch(/^delete from ops_alert_kv/)
    const empty = { raw: async () => ({ rows: [] }) }
    expect(await overrunCount(empty, 0)).toBe(0)
  })

  it("containerReporter logs, writes the row, and never throws when alerting fails", async () => {
    const warn = jest.fn()
    const error = jest.fn()
    const logger = { warn, error }
    const raw = jest.fn(async () => ({}))
    await containerReporter({
      [ContainerRegistrationKeys.LOGGER]: logger,
      [ContainerRegistrationKeys.PG_CONNECTION]: { raw },
    })([promoNeed])
    expect(warn.mock.calls[0][0]).toMatch(/promotion.usage_overrun/)
    expect(raw).toHaveBeenCalledTimes(1)
    expect(error).not.toHaveBeenCalled()

    const failing = jest.fn(async () => {
      throw Object.assign(new Error("x"), { name: "DbDown" })
    })
    await containerReporter({
      [ContainerRegistrationKeys.LOGGER]: logger,
      [ContainerRegistrationKeys.PG_CONNECTION]: { raw: failing },
    })([promoNeed])
    expect(error.mock.calls[0][0]).toMatch(
      /overrun_alert_failed.*reason=DbDown/
    )

    await containerReporter({ [ContainerRegistrationKeys.LOGGER]: logger })([
      promoNeed,
    ])
    expect(error.mock.calls[1][0]).toMatch(/reason=no_pg_connection/)

    // A cradle whose getters throw (awilix resolution errors): console is used.
    const cradle = new Proxy(
      {},
      {
        get: () => {
          throw new Error("unresolvable")
        },
      }
    )
    const spy = jest.spyOn(console, "warn").mockImplementation(() => undefined)
    const spyErr = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined)
    await expect(
      containerReporter(cradle)([promoNeed])
    ).resolves.toBeUndefined()
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
    spyErr.mockRestore()
    await expect(containerReporter(undefined)([])).resolves.toBeUndefined()
  })

  it("install refuses a class without registerUsage and wires the container reporter", async () => {
    expect(installPromotionOverrunHonour({ prototype: {} })).toBe(false)
    expect(installPromotionOverrunHonour(null as never)).toBe(false)
    class Svc {
      __container__ = {}
      async registerUsage() {
        return "ok"
      }
    }
    expect(installPromotionOverrunHonour(Svc)).toBe(true)
    expect(await new Svc().registerUsage()).toBe("ok")
  })

  it("overrunNeeds: no attribute value in the context reads no usage row", async () => {
    const list = jest.fn(async () => [])
    const { svc } = svcOf({
      listCampaignBudgetUsages: list,
      listPromotions: async () => [
        {
          id: "p_a",
          code: "ATTR",
          campaign: {
            budget: {
              id: "b_a",
              type: "use_by_attribute",
              limit: 1,
              attribute: "customer_id",
            },
          },
        },
      ],
    })
    expect(await overrunNeeds(svc, [{ code: "ATTR", amount: 1 }], {})).toEqual(
      []
    )
    expect(list).not.toHaveBeenCalled()
  })

  it("overrunNeeds: an attribute usage not read yet counts as 0", async () => {
    // The attribute name changes between reads (a budget edited mid-check):
    // the second lookup misses the map and falls back to 0.
    let reads = 0
    const budget = {
      id: "b_a",
      type: "use_by_attribute",
      limit: 1,
      get attribute() {
        return ++reads <= 2 ? "customer_id" : "customer_email"
      },
    }
    const { svc } = svcOf({
      listCampaignBudgetUsages: async () => [{ id: "u", used: 1 }],
      listPromotions: async () => [
        { id: "p_a", code: "ATTR", campaign: { budget } },
      ],
    })
    const needs = await overrunNeeds(svc, [{ code: "ATTR", amount: 1 }], {
      customer_id: "cus_1",
      customer_email: "a@b.test",
    })
    // used 0 + add 1 fits the limit of 1: no overrun.
    expect(needs).toEqual([])
  })

  it("an installed service honours an overrun with its container's reporter", async () => {
    const raw = jest.fn(async () => {
      throw {}
    })
    const error = jest.fn()
    let first = true
    let limit = 1
    class Svc {
      __container__ = {
        [ContainerRegistrationKeys.LOGGER]: { warn: jest.fn(), error },
        [ContainerRegistrationKeys.PG_CONNECTION]: { raw },
      }
      async registerUsage() {
        if (first) {
          first = false
          throw {
            type: "not_allowed",
            message: "Promotion usage exceeds the limit.",
          }
        }
        return limit
      }
      async listPromotions() {
        return [{ id: "p", code: "X", limit, used: 1 }]
      }
      async updatePromotions(d: { limit: number }[]) {
        limit = d[0].limit
      }
    }
    installPromotionOverrunHonour(Svc)
    const svc = new Svc() as any
    // Medusa may call without actions or context: treated as empty, so the
    // read finds no need and the registration is simply retried.
    expect(await svc.registerUsage(undefined, undefined)).toBe(1)
    first = true
    expect(await svc.registerUsage([{ code: "X", amount: 1 }], {})).toBe(2)
    expect(raw).toHaveBeenCalledTimes(1)
    expect(error.mock.calls[0][0]).toMatch(/reason=error/)
  })
})
