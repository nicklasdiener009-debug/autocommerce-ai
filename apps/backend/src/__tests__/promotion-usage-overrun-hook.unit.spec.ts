/**
 * B126-02 (decision F1): the workflow hook file patches Medusa's promotion
 * module service once at load. The wrapper's behaviour has its own unit
 * specs in lib/checkout/__tests__; HTTP specs run the real module.
 */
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

describe("promotion-usage-overrun hook", () => {
  it("wraps the promotion module's registerUsage when loaded", async () => {
    require("../workflows/hooks/promotion-usage-overrun")
    const patched = FakePromotionService.prototype.registerUsage
    expect(patched).not.toBe(original)
    await expect(
      (new FakePromotionService() as any).registerUsage([], {})
    ).resolves.toBe("registered")
  })
})
