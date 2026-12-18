import {
  deepHealth,
  deepProbeAllowed,
  stripeConfigured,
} from "../../../../lib/ready/deep"
import { GET } from "../route"

const ok = async () => {}
const tables = (rows: number) => async () => [
  { name: "mikro_orm_migrations", rows },
]
const env = { STRIPE_SECRET_KEY: "sk_" + "test_x" } as NodeJS.ProcessEnv

describe("deepHealth", () => {
  it("healthy when everything is fine, redis skipped without URL", async () => {
    const r = await deepHealth(
      { postgres: ok, redis: null, migrationTables: tables(3) },
      env
    )
    expect(r.healthy).toBe(true)
    expect(r.checks.redis).toBe("skipped")
  })
  it("fails when no migration table or empty table", async () => {
    const none = await deepHealth(
      { postgres: ok, redis: ok, migrationTables: async () => [] },
      env
    )
    expect(none.checks.migrations).toBe("fail")
    const empty = await deepHealth(
      { postgres: ok, redis: ok, migrationTables: tables(0) },
      env
    )
    expect(empty.healthy).toBe(false)
  })
  it("fails when Stripe key missing or blank", async () => {
    expect(stripeConfigured({} as NodeJS.ProcessEnv)).toBe(false)
    expect(
      stripeConfigured({ STRIPE_SECRET_KEY: "  " } as NodeJS.ProcessEnv)
    ).toBe(false)
    const r = await deepHealth(
      { postgres: ok, redis: ok, migrationTables: tables(1) },
      {} as NodeJS.ProcessEnv
    )
    expect(r.checks.stripe_config).toBe("fail")
  })
  it("fails when postgres throws or hangs past the timeout", async () => {
    const r = await deepHealth(
      {
        postgres: () => new Promise(() => {}),
        redis: ok,
        migrationTables: tables(1),
      },
      env,
      20
    )
    expect(r.checks.postgres).toBe("fail")
  })
  it("never exposes the key value", async () => {
    const r = await deepHealth(
      { postgres: ok, redis: ok, migrationTables: tables(1) },
      env
    )
    expect(JSON.stringify(r)).not.toContain("test_x")
  })
})

const TOKEN = "t".repeat(16) + "-probe-" + "x".repeat(16)

function call(header: string | undefined) {
  const raw = jest.fn(async (sql: string) =>
    sql.startsWith("select table_name")
      ? { rows: [{ table_name: "mikro_orm_migrations" }] }
      : { rows: [{ n: 2 }] }
  )
  const r: any = { headers: {} }
  r.setHeader = (k: string, v: string) => void (r.headers[k] = v)
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  const req: any = {
    scope: { resolve: () => ({ raw }) },
    get: (h: string) =>
      h.toLowerCase() === "x-ac-health-token" ? header : undefined,
  }
  return { r, raw, run: () => GET(req, r) }
}

describe("GET /health/deep (B156-07: probe secret)", () => {
  const saved = { ...process.env }
  beforeEach(() => {
    process.env = { ...saved }
    delete process.env.STRIPE_SECRET_KEY
    delete process.env.REDIS_URL
    process.env.HEALTH_DEEP_TOKEN = TOKEN
  })
  afterAll(() => {
    process.env = saved
  })

  it.each([
    ["no header", undefined],
    ["wrong token", TOKEN.slice(0, -1) + "y"],
    ["token prefix", TOKEN.slice(0, 20)],
    ["empty", ""],
  ])(
    "%s: 404 like an unknown route, no check runs, no state in the body",
    async (_n, h) => {
      const c = call(h)
      await c.run()
      expect(c.r.code).toBe(404)
      expect(c.r.body).toEqual({ code: "not_found", message: "not found" })
      expect(c.raw).not.toHaveBeenCalled()
      expect(JSON.stringify(c.r.body)).not.toMatch(/stripe|migration/i)
      expect(c.r.headers["Cache-Control"]).toBe("no-store")
    }
  )

  it("token unset or shorter than 32 characters: off for everyone", async () => {
    delete process.env.HEALTH_DEEP_TOKEN
    const c = call(TOKEN)
    await c.run()
    expect(c.r.code).toBe(404)
    process.env.HEALTH_DEEP_TOKEN = "short-token"
    expect(deepProbeAllowed("short-token", process.env)).toBe(false)
  })

  it("with the token: the checks, 503 with no-store when Stripe is not configured", async () => {
    const c = call(TOKEN)
    await c.run()
    expect(c.r.code).toBe(503)
    expect(c.r.body.checks.migrations).toBe("ok")
    expect(c.r.body.checks.stripe_config).toBe("fail")
    expect(c.r.headers["Cache-Control"]).toBe("no-store")
  })
})
