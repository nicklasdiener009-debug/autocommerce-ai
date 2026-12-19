import { createStripeClient, STRIPE_TIMEOUT_MS } from "../client"

describe("stripe client timeout (B135-06)", () => {
  it("sets a 20 s per-try timeout and 2 retries on the shared client", () => {
    const key = "sk_" + "test_" + "x".repeat(24)
    const c = createStripeClient({ apiKey: key } as any) as any
    expect(STRIPE_TIMEOUT_MS).toBe(20_000)
    expect(c.getApiField("timeout")).toBe(20_000)
    expect(c.getMaxNetworkRetries()).toBe(2)
  })
})
