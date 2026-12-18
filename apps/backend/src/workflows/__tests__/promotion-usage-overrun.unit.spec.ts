import PromotionModule from "@medusajs/medusa/promotion"
import "../hooks/promotion-usage-overrun"

jest.mock("@medusajs/medusa/promotion", () => ({
  __esModule: true,
  default: {
    service: class {
      calls = 0
      async registerUsage() {
        if (!this.calls++)
          throw Object.assign(new Error("Promotion usage exceeds the limit."), {
            type: "not_allowed",
          })
        return "ok"
      }
    },
  },
}))

it("installs the paid overrun handler on the promotion service at startup", async () => {
  const Service = (PromotionModule as any).service
  const svc = new Service()
  const logger = { warn: jest.fn(), error: jest.fn() }
  Object.assign(svc, {
    __container__: { logger },
    listPromotions: jest
      .fn()
      .mockResolvedValue([{ id: "p", code: "A", limit: 1, used: 1 }]),
    updatePromotions: jest.fn(),
  })
  await expect(svc.registerUsage([{ code: "A", amount: 1 }], {})).resolves.toBe(
    "ok"
  )
  expect(svc.updatePromotions).toHaveBeenCalledWith([{ id: "p", limit: 2 }])
  expect(logger.warn).toHaveBeenCalledWith(
    expect.stringContaining("promotion.usage_overrun")
  )
  expect(logger.error).toHaveBeenCalledWith(
    expect.stringContaining("no_pg_connection")
  )
})
