import { GET } from "../route"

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
