import PromotionModule from "@medusajs/medusa/promotion"
import "../promotion-usage-overrun"

/**
 * B156-09: loading the hook file patches Medusa's promotion service once
 * (B126-02, decision F1), so a paid overrun is honoured at runtime.
 */
describe("promotion usage overrun hook", () => {
  it("installs the honour wrapper on the promotion module service", () => {
    const proto = (
      PromotionModule as unknown as { service: { prototype: any } }
    ).service.prototype
    expect(proto[Symbol.for("ac.promotion.honourPaidOverrun")]).toBe(true)
    expect(typeof proto.registerUsage).toBe("function")
  })
})
