import { buyerEmailKey } from "../rate-limits"

// B156-09: the B135-03 buyer limiter key is one-way and normalised.
describe("buyerEmailKey", () => {
  it("hashes a normalised address and treats a missing one as empty", () => {
    const k = buyerEmailKey(" Buyer@Example.com ")
    expect(k).toMatch(/^[0-9a-f]{64}$/)
    expect(k).toBe(buyerEmailKey("buyer@example.com"))
    expect(k).not.toContain("buyer")
    expect(buyerEmailKey(null)).toBe(buyerEmailKey(""))
    expect(buyerEmailKey(undefined)).toBe(buyerEmailKey(""))
  })
})
