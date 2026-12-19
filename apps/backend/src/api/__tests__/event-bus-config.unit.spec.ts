/**
 * Security review B-02: failed event-bus jobs (e.g. a payment webhook after
 * its last retry) are removed, so their payload does not stay in Redis.
 */
describe("event bus job options (B-02)", () => {
  it("sets removeOnFail on the Redis event bus", () => {
    const previous = process.env.REDIS_URL
    process.env.REDIS_URL = "redis://localhost:6379"
    const prevEnv = process.env.AC_ENVIRONMENT
    process.env.AC_ENVIRONMENT = "staging"
    try {
      jest.isolateModules(() => {
        const config = require("../../../medusa-config")
        const raw = (config.default ?? config).modules ?? []
        const modules: any[] = Array.isArray(raw) ? raw : Object.values(raw)
        const bus = modules.find(
          (m) => m?.resolve === "@medusajs/medusa/event-bus-redis"
        )
        expect(bus?.options?.jobOptions?.removeOnFail).toBe(true)
        // B175-08: the queue carries the environment
        expect(bus?.options?.queueName).toBe("events-queue-staging")
      })
    } finally {
      if (prevEnv === undefined) delete process.env.AC_ENVIRONMENT
      else process.env.AC_ENVIRONMENT = prevEnv
      if (previous === undefined) {
        delete process.env.REDIS_URL
      } else {
        process.env.REDIS_URL = previous
      }
    }
  })
})

describe("event queue name per environment (B175-08)", () => {
  const { eventQueueName } = require("../../lib/ops/event-queue")
  it("carries the environment, never the shared default", () => {
    expect(eventQueueName({ AC_ENVIRONMENT: "staging" })).toBe("events-queue-staging")
    expect(eventQueueName({ AC_ENVIRONMENT: "production" })).toBe("events-queue-production")
    expect(eventQueueName({ NODE_ENV: "production" })).toBe("events-queue-production")
    expect(eventQueueName({})).toBe("events-queue-development")
  })
  it("honours an explicit name, but not the old shared default", () => {
    expect(eventQueueName({ EVENT_QUEUE_NAME: "q:prod", AC_ENVIRONMENT: "production" })).toBe("q-prod")
    expect(eventQueueName({ EVENT_QUEUE_NAME: "events-queue", AC_ENVIRONMENT: "production" })).toBe("events-queue-production")
  })
})
