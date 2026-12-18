import { GET, readinessShared, resetReadyCache } from "../route"

function res() {
  const r: any = { headers: {} as Record<string, string> }
  r.setHeader = (k: string, v: string) => void (r.headers[k] = v)
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (raw: () => Promise<unknown>) =>
  ({ scope: { resolve: () => ({ raw }) } }) as any

describe("GET /ready", () => {
  const url = process.env.REDIS_URL
  afterEach(() => {
    resetReadyCache()
    if (url === undefined) delete process.env.REDIS_URL
    else process.env.REDIS_URL = url
  })

  it("returns 200 with Postgres ok and no Redis configured", async () => {
    delete process.env.REDIS_URL
    const r = res()
    await GET(
      req(async () => []),
      r
    )
    expect(r.code).toBe(200)
    expect(r.body.checks.postgres).toBe("ok")
    expect(r.headers["Cache-Control"]).toBe("no-store")
  })

  it("returns 503 when Postgres fails", async () => {
    delete process.env.REDIS_URL
    const r = res()
    await GET(
      req(async () => {
        throw new Error("down")
      }),
      r
    )
    expect(r.code).toBe(503)
    expect(r.body.ready).toBe(false)
  })

  it("returns 503 when Redis is unreachable", async () => {
    process.env.REDIS_URL = "redis://127.0.0.1:1"
    const r = res()
    await GET(
      req(async () => []),
      r
    )
    expect(r.code).toBe(503)
    expect(r.body.checks.redis).toBe("fail")
  })
})

describe("readinessShared (AG-015-21)", () => {
  afterEach(() => resetReadyCache())
  const ok = {
    ready: true,
    checks: { postgres: "ok", redis: "skipped", queue: "skipped" },
  } as const

  it("runs one evaluation for concurrent probes", async () => {
    let calls = 0
    let release!: () => void
    const run = () => {
      calls++
      return new Promise<any>((r) => (release = () => r(ok)))
    }
    const a = readinessShared(run)
    const b = readinessShared(run)
    release()
    expect(await a).toBe(await b)
    expect(calls).toBe(1)
  })

  it("reuses the answer for 2 s, then evaluates again", async () => {
    let t = 1_000
    let calls = 0
    const run = async () => (calls++, ok as any)
    await readinessShared(run, () => t)
    t += 1_999
    await readinessShared(run, () => t)
    expect(calls).toBe(1)
    t += 1
    await readinessShared(run, () => t)
    expect(calls).toBe(2)
  })
})
