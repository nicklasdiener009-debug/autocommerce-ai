import {
  ContainerRegistrationKeys as Keys,
  MedusaError,
} from "@medusajs/framework/utils"
import {
  containerReporter,
  overrunCount,
  recordOverrun,
  grantRoom,
  honourPaidOverrun,
  overrunNeeds,
  type PromotionModuleLike,
} from "../promotion-overrun"

const need = {
  scope: "budget_attribute",
  promotion_id: "p",
  budget_id: "b",
  budget_type: "spend_by_attribute",
  attribute_value: "guest@example.test",
  limit: 4,
  used: 3,
  add: 2,
} as const

function service() {
  return {
    listPromotions: jest.fn(),
    listCampaignBudgetUsages: jest.fn(),
    updateCampaignBudgetUsages: jest.fn(),
    updatePromotions: jest.fn(),
    updateCampaignBudgets: jest.fn(),
  } satisfies PromotionModuleLike
}

describe("promotion budget adjustments", () => {
  it("skips a missing attribute and only grants the shortfall on shared spend", async () => {
    const svc = service()
    svc.listPromotions.mockResolvedValue(
      ["spend", "use_by_attribute"].map((type) => ({
        id: type,
        code: type,
        campaign: {
          budget: {
            id: type,
            type,
            used: 4,
            limit: 5,
            attribute: "customer_id",
          },
        },
      }))
    )
    const needs = await overrunNeeds(
      svc,
      [
        { code: "spend", amount: 3 },
        { code: "use_by_attribute", amount: 1 },
      ],
      {}
    )
    expect(svc.listCampaignBudgetUsages).not.toHaveBeenCalled()
    expect(needs).toHaveLength(1)
    await grantRoom(svc, needs)
    expect(svc.updateCampaignBudgets).toHaveBeenCalledWith([
      { id: "spend", limit: 7 },
    ])
  })
  it.each([true, false])(
    "raises the shared cap only for an oversized single order, existing row %s",
    async (exists) => {
      const svc = service()
      svc.listCampaignBudgetUsages.mockResolvedValue(
        exists ? [{ id: "r", used: 3 }] : []
      )
      await grantRoom(svc, [{ ...need, add: 7 }])
      expect(svc.updateCampaignBudgets).toHaveBeenCalledWith([
        { id: "b", limit: 7 },
      ])
      if (exists)
        expect(svc.updateCampaignBudgetUsages).toHaveBeenCalledWith([
          { id: "r", used: 0 },
        ])
      else expect(svc.updateCampaignBudgetUsages).not.toHaveBeenCalled()
    }
  )
  it("honours a concurrently deleted customer counter without raising its limit", async () => {
    const svc = service()
    svc.listCampaignBudgetUsages.mockResolvedValue([])
    await grantRoom(svc, [need])
    expect(svc.updateCampaignBudgets).not.toHaveBeenCalled()
    expect(svc.updateCampaignBudgetUsages).not.toHaveBeenCalled()
  })
  it("retries a transient refusal without granting or reporting nonexistent usage", async () => {
    const svc = service()
    const register = jest
      .fn()
      .mockRejectedValueOnce({
        type: "not_allowed",
        message: "Promotion usage exceeds the limit.",
      })
      .mockResolvedValueOnce("paid")
    const report = jest.fn()
    const wrapped = honourPaidOverrun(register, report)
    // Defensive fallback when an untyped caller supplies neither argument.
    await expect(Reflect.apply(wrapped, svc, [])).resolves.toBe("paid")
    expect(register).toHaveBeenCalledTimes(2)
    expect(svc.listPromotions).not.toHaveBeenCalled()
    expect(report).not.toHaveBeenCalled()
  })
})

describe("promotion overrun alerts", () => {
  const logger = { warn: jest.fn(), error: jest.fn() }
  beforeEach(() => jest.clearAllMocks())
  it("stores a redacted alert and logs no customer attributes", async () => {
    const raw = jest.fn().mockResolvedValue({})
    await containerReporter({
      [Keys.LOGGER]: logger,
      [Keys.PG_CONNECTION]: { raw },
    })([need])
    expect(raw).toHaveBeenCalledTimes(1)
    const [sql, [id, value]] = raw.mock.calls[0]
    expect(sql).toContain("insert into ops_alert_kv")
    expect(id).toMatch(/^promo_overrun:/)
    expect(JSON.parse(value)).toMatchObject({
      at: expect.any(Number),
      promotion_id: "p",
      budget_id: "b",
      used: 3,
      add: 2,
    })
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(
      JSON.stringify([raw.mock.calls, logger.warn.mock.calls])
    ).not.toContain(need.attribute_value)
    expect(logger.error).not.toHaveBeenCalled()
  })
  it.each([
    [new TypeError("private message"), "TypeError"],
    [null, "error"],
  ] as const)(
    "survives alert persistence failure %s",
    async (error, reason) => {
      const raw = jest.fn().mockRejectedValue(error)
      await containerReporter({
        [Keys.LOGGER]: logger,
        [Keys.PG_CONNECTION]: { raw },
      })([need])
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining(reason))
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain(
        "private message"
      )
    }
  )
  it("falls back to console when container resolution fails", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {})
    const error = jest.spyOn(console, "error").mockImplementation(() => {})
    try {
      await containerReporter(
        new Proxy(
          {},
          {
            get() {
              throw new MedusaError(MedusaError.Types.NOT_FOUND, "unavailable")
            },
          }
        )
      )([need])
      expect(warn).toHaveBeenCalledTimes(1)
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("no_pg_connection")
      )
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })
  it("prunes only older alerts then counts the active window", async () => {
    const raw = jest
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rows: [{ n: "2" }] })
    expect(await overrunCount({ raw }, 1000)).toBe(2)
    const args = ["promo_overrun:%", new Date(1000).toISOString()]
    expect(raw).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("created_at < ?"),
      args
    )
    expect(raw).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("created_at >= ? and deleted_at is null"),
      args
    )
    raw.mockResolvedValue({ rows: [] })
    expect(await overrunCount({ raw }, 1000)).toBe(0)
  })
})

it("never charges a new customer for the previous customer’s usage if the context changes during lookup", async () => {
  const svc = service()
  const context = { customer_id: "a" }
  svc.listPromotions.mockResolvedValue([
    {
      id: "p",
      code: "A",
      campaign: {
        budget: {
          id: "b",
          type: "use_by_attribute",
          attribute: "customer_id",
          limit: 1,
        },
      },
    },
  ])
  svc.listCampaignBudgetUsages.mockImplementation(async () => {
    context.customer_id = "b"
    return [{ id: "u", used: 1 }]
  })
  expect(await overrunNeeds(svc, [{ code: "A", amount: 1 }], context)).toEqual(
    []
  )
  expect(svc.listCampaignBudgetUsages).toHaveBeenCalledWith({
    budget_id: "b",
    attribute_value: "a",
  })
})
it("preserves separate alert records for simultaneous overruns", async () => {
  const raw = jest.fn().mockResolvedValue({})
  await Promise.all([
    recordOverrun({ raw }, need, 1000),
    recordOverrun({ raw }, need, 1000),
  ])
  const [[, [first, payload]], [, [second]]] = raw.mock.calls
  expect(first).not.toBe(second)
  expect(JSON.parse(payload).at).toBe(1000)
})
