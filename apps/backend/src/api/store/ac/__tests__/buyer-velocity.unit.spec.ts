import { buyerEmailKey, startEmailLimiter } from "../rate-limits"

/** B135-03: checkout start velocity per buyer e-mail, keyed by a hash only. */
describe("buyer e-mail velocity key", () => {
  it("is a one-way hash, the same for case and spacing variants", () => {
    const k = buyerEmailKey("Buyer@Example.test ")
    expect(k).toMatch(/^[0-9a-f]{64}$/)
    expect(k).toBe(buyerEmailKey("buyer@example.test"))
    expect(k).not.toContain("example")
    expect(buyerEmailKey("other@example.test")).not.toBe(k)
  })

  it("defaults to 20 starts per hour, configurable, capped at one hour", () => {
    const prev = { ...process.env }
    try {
      delete process.env.START_EMAIL_RATE_LIMIT
      delete process.env.START_EMAIL_RATE_WINDOW_SECONDS
      expect(startEmailLimiter.options).toMatchObject({
        name: "start_email",
        limit: 20,
        windowSeconds: 3600,
        failMode: "open",
      })
      process.env.START_EMAIL_RATE_LIMIT = "5"
      process.env.START_EMAIL_RATE_WINDOW_SECONDS = "86400"
      expect(startEmailLimiter.options).toMatchObject({
        limit: 5,
        windowSeconds: 3600,
      })
    } finally {
      process.env = prev
    }
  })
})
