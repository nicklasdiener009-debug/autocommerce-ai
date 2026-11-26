/**
 * Security review B-02: failed event-bus jobs (e.g. a payment webhook after
 * its last retry) are removed, so their payload does not stay in Redis.
 */
describe("event bus job options (B-02)", () => {
  it("sets removeOnFail on the Redis event bus", () => {
    const previous = process.env.REDIS_URL
    process.env.REDIS_URL = "redis://localhost:6379"
    try {
      jest.isolateModules(() => {
        const config = require("../../../medusa-config")
        const raw = (config.default ?? config).modules ?? []
        const modules: any[] = Array.isArray(raw) ? raw : Object.values(raw)
        const bus = modules.find(
          (m) => m?.resolve === "@medusajs/medusa/event-bus-redis"
        )
        expect(bus?.options?.jobOptions?.removeOnFail).toBe(true)
      })
    } finally {
      if (previous === undefined) {
        delete process.env.REDIS_URL
      } else {
        process.env.REDIS_URL = previous
      }
    }
  })
})
