import {
  CHECK_TIMEOUT_MS,
  RESULT_TTL_MS,
  evaluateReady,
  evaluateReadyShared,
  resetReadyCache,
} from "../route"

const ok = async () => undefined
const bad = async () => {
  throw new Error("connect ECONNREFUSED 10.0.0.5:5432 password=secret")
}

describe("GET /ready evaluation (AG-015-21)", () => {
  it("is ready when every check passes; redis may be skipped", async () => {
    const r = await evaluateReady({ database: ok, pauseState: ok })
    expect(r).toEqual({
      ready: true,
      body: {
        status: "ready",
        checks: { database: "ok", redis: "skipped", pause_state: "ok" },
      },
    })
  })

  it("is not ready when one check fails, without leaking internals", async () => {
    const warn = jest.fn()
    const r = await evaluateReady(
      { database: ok, redis: bad, pauseState: ok },
      { warn }
    )
    expect(r.ready).toBe(false)
    expect(r.body.checks).toEqual({
      database: "ok",
      redis: "fail",
      pause_state: "ok",
    })
    const out = JSON.stringify(r.body) + warn.mock.calls.join()
    expect(out).not.toMatch(/ECONNREFUSED|10\.0\.0\.5|secret/)
    expect(warn).toHaveBeenCalledWith("[ready] check.failed check=redis reason=error")
  })

  it("fails a hanging check after the timeout", async () => {
    jest.useFakeTimers()
    const p = evaluateReady({
      database: () => new Promise(() => undefined),
      pauseState: ok,
    })
    await jest.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS + 1)
    const r = await p
    jest.useRealTimers()
    expect(r.body.checks.database).toBe("fail")
    expect(r.ready).toBe(false)
  })

  it("shares one in-flight evaluation and caches the answer briefly", async () => {
    resetReadyCache()
    const database = jest.fn(ok)
    const ports = { database, pauseState: ok }
    let t = 1000
    const [a, b] = await Promise.all([
      evaluateReadyShared(ports, undefined, () => t),
      evaluateReadyShared(ports, undefined, () => t),
    ])
    expect(a).toBe(b)
    await evaluateReadyShared(ports, undefined, () => t + 1)
    expect(database).toHaveBeenCalledTimes(1)
    await evaluateReadyShared(ports, undefined, () => t + RESULT_TTL_MS + 1)
    expect(database).toHaveBeenCalledTimes(2)
  })
})
