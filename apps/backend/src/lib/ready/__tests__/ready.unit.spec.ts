import { readiness, type ReadyPorts } from "../index"

const ok = async () => undefined
const base: ReadyPorts = {
  postgres: ok,
  redis: ok,
  queueWaiting: async () => 3,
}

describe("readiness", () => {
  it("is ready when every check passes", async () => {
    expect(await readiness(base)).toEqual({
      ready: true,
      checks: { postgres: "ok", redis: "ok", queue: "ok" },
    })
  })

  it("fails when Postgres throws", async () => {
    const r = await readiness({
      ...base,
      postgres: async () => {
        throw new Error("db down")
      },
    })
    expect(r.ready).toBe(false)
    expect(r.checks.postgres).toBe("fail")
    expect(JSON.stringify(r)).not.toContain("db down")
  })

  it("fails when Redis throws or hangs past the timeout", async () => {
    const down = await readiness({
      ...base,
      redis: async () => {
        throw new Error("x")
      },
    })
    expect(down.checks.redis).toBe("fail")
    const hang = await readiness(
      { ...base, redis: () => new Promise(() => undefined) },
      { timeoutMs: 20 }
    )
    expect(hang.ready).toBe(false)
    expect(hang.checks.redis).toBe("fail")
  })

  it("fails when the queue backlog exceeds the limit", async () => {
    const r = await readiness(
      { ...base, queueWaiting: async () => 11 },
      { queueMaxWaiting: 10 }
    )
    expect(r.checks.queue).toBe("fail")
    expect(r.ready).toBe(false)
  })

  it("skips redis and queue when REDIS_URL is not set", async () => {
    const r = await readiness({ postgres: ok, redis: null, queueWaiting: null })
    expect(r).toEqual({
      ready: true,
      checks: { postgres: "ok", redis: "skipped", queue: "skipped" },
    })
  })
})
