import { deepHealth, stripeConfigured } from "../../../../lib/ready/deep"
import { GET } from "../route"

const ok = async () => {}
const tables = (rows: number) => async () => [{ name: "mikro_orm_migrations", rows }]
const env = { STRIPE_SECRET_KEY: "sk_" + "test_x" } as NodeJS.ProcessEnv

describe("deepHealth", () => {
  it("healthy when everything is fine, redis skipped without URL", async () => {
    const r = await deepHealth({ postgres: ok, redis: null, migrationTables: tables(3) }, env)
    expect(r.healthy).toBe(true)
    expect(r.checks.redis).toBe("skipped")
  })
  it("fails when no migration table or empty table", async () => {
    const none = await deepHealth({ postgres: ok, redis: ok, migrationTables: async () => [] }, env)
    expect(none.checks.migrations).toBe("fail")
    const empty = await deepHealth({ postgres: ok, redis: ok, migrationTables: tables(0) }, env)
    expect(empty.healthy).toBe(false)
  })
  it("fails when Stripe key missing or blank", async () => {
    expect(stripeConfigured({} as NodeJS.ProcessEnv)).toBe(false)
    expect(stripeConfigured({ STRIPE_SECRET_KEY: "  " } as NodeJS.ProcessEnv)).toBe(false)
    const r = await deepHealth({ postgres: ok, redis: ok, migrationTables: tables(1) }, {} as NodeJS.ProcessEnv)
    expect(r.checks.stripe_config).toBe("fail")
  })
  it("fails when postgres throws or hangs past the timeout", async () => {
    const r = await deepHealth(
      { postgres: () => new Promise(() => {}), redis: ok, migrationTables: tables(1) },
      env,
      20
    )
    expect(r.checks.postgres).toBe("fail")
  })
  it("never exposes the key value", async () => {
    const r = await deepHealth({ postgres: ok, redis: ok, migrationTables: tables(1) }, env)
    expect(JSON.stringify(r)).not.toContain("test_x")
  })
})

describe("GET /health/deep", () => {
  it("returns 503 with no-store when Stripe is not configured", async () => {
    const saved = process.env.STRIPE_SECRET_KEY
    const redisUrl = process.env.REDIS_URL
    delete process.env.STRIPE_SECRET_KEY
    delete process.env.REDIS_URL
    const raw = async (sql: string) =>
      sql.startsWith("select table_name")
        ? { rows: [{ table_name: "mikro_orm_migrations" }] }
        : { rows: [{ n: 2 }] }
    const r: any = { headers: {} }
    r.setHeader = (k: string, v: string) => void (r.headers[k] = v)
    r.status = (c: number) => ((r.code = c), r)
    r.json = (b: unknown) => ((r.body = b), r)
    await GET({ scope: { resolve: () => ({ raw }) } } as any, r)
    if (saved !== undefined) process.env.STRIPE_SECRET_KEY = saved
    if (redisUrl !== undefined) process.env.REDIS_URL = redisUrl
    expect(r.code).toBe(503)
    expect(r.body.checks.migrations).toBe("ok")
    expect(r.headers["Cache-Control"]).toBe("no-store")
  })
})
