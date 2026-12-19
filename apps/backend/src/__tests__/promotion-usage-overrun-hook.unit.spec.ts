/** B126-02: the workflow hook installs the overrun honour on Medusa's promotion service. */
class FakePromotionService {
  async registerUsage() {
    return "registered"
  }
}
const original = FakePromotionService.prototype.registerUsage
jest.mock("@medusajs/medusa/promotion", () => ({
  __esModule: true,
  default: { service: FakePromotionService },
}))

describe("promotion usage overrun hook", () => {
  it("wraps registerUsage once when loaded", async () => {
    require("../workflows/hooks/promotion-usage-overrun")
    expect(FakePromotionService.prototype.registerUsage).not.toBe(original)
    await expect(new FakePromotionService().registerUsage()).resolves.toBe(
      "registered"
    )
  })
})
