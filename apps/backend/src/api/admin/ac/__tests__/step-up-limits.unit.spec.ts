import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { authFailureLimit } from "../../../guards/public-abuse"
import { checkStepUp, SELF_CONFIRM_METHOD, stepUp } from "../self-confirm"
import { closeRateLimitRedis } from "../../../../lib/rate-limit/redis"

/**
 * IR-W2-221 H1: the step-up password check shares the login brute-force
 * protection (per-IP auth limit, per-account failure lockout) and audits
 * every failed attempt. In-memory limiter store (no REDIS_URL).
 */

const SAVED = { ...process.env }
const PASSWORD = "right-password"
let seq = 0

function harness(email: string, ip: string) {
  const audits: Record<string, unknown>[] = []
  const authenticate = jest.fn(async (_p: string, d: any) => ({
    success: d.body.password === PASSWORD,
    authIdentity: { app_metadata: { user_id: "user_owner" } },
  }))
  const scope = {
    resolve: (k: string) => {
      if (k === Modules.USER)
        return { listUsers: async () => [{ id: "user_owner", email }] }
      if (k === Modules.AUTH) return { authenticate }
      if (k === "admin_audit")
        return { createAdminAudits: async (r: any) => audits.push(r) }
      if (k === ContainerRegistrationKeys.LOGGER)
        return { warn: () => undefined }
      throw new Error(`unexpected ${k}`)
    },
  }
  const req: any = {
    headers: {},
    params: {},
    body: {},
    query: {},
    socket: { remoteAddress: ip },
    scope,
  }
  return { req, audits, authenticate }
}

const subject = {
  user_id: "user_owner",
  kind: "approval" as const,
  subject_id: "apr_1",
  store_id: "sc_A",
}

function res() {
  const r: any = { statusCode: 200, headers: {} as Record<string, string> }
  r.status = (c: number) => ((r.statusCode = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  r.setHeader = (k: string, v: string) => (r.headers[k] = v)
  return r
}

const fresh = () => `owner${++seq}@x.test`

beforeEach(() => {
  process.env = { ...SAVED }
  delete process.env.REDIS_URL
  process.env.AUTH_IP_RATE_LIMIT = "1000"
  process.env.AUTH_IDENTIFIER_IP_RATE_LIMIT = "3"
  process.env.AUTH_IDENTIFIER_RATE_LIMIT = "5"
})
afterAll(async () => {
  await closeRateLimitRedis()
  process.env = SAVED
})

describe("step-up behind the login brute-force protection (IR-W2-221)", () => {
  it("passes with the right password and writes no failure row", async () => {
    const h = harness(fresh(), "192.0.2.20")
    expect(await checkStepUp(h.req, subject, PASSWORD)).toEqual({ ok: true })
    expect(h.audits).toHaveLength(0)
  })

  it("audits each failure; after N failures even the right password gets 429 without a check", async () => {
    const h = harness(fresh(), "192.0.2.21")
    for (let i = 0; i < 3; i++)
      expect(await checkStepUp(h.req, subject, "wrong")).toEqual({
        ok: false,
        status: 401,
      })
    expect(h.audits).toHaveLength(3)
    expect(h.audits[0]).toMatchObject({
      actor_id: "user_owner",
      method: SELF_CONFIRM_METHOD,
      route: "self_confirmed.approval.step_up_failed",
      path_ids: "apr_1",
      store_id: "sc_A",
      status: 401,
    })
    expect(JSON.stringify(h.audits)).not.toContain("wrong")
    h.authenticate.mockClear()
    const r = await checkStepUp(h.req, subject, PASSWORD)
    expect(r).toMatchObject({ ok: false, status: 429 })
    expect(h.authenticate).not.toHaveBeenCalled()
  })

  it("per-account ceiling holds across IPs", async () => {
    const email = fresh()
    for (let i = 0; i < 5; i++) {
      const h = harness(email, `192.0.2.${30 + i}`)
      expect((await checkStepUp(h.req, subject, "wrong")).ok).toBe(false)
    }
    const h = harness(email, "192.0.2.99")
    expect(await checkStepUp(h.req, subject, PASSWORD)).toMatchObject({
      status: 429,
    })
  })

  it("a login lockout also blocks step-up (shared counters)", async () => {
    const email = fresh()
    const ip = "192.0.2.40"
    for (let i = 0; i < 3; i++) {
      const out: any = res()
      const listeners: (() => void)[] = []
      out.on = (ev: string, fn: () => void) =>
        ev === "finish" && listeners.push(fn)
      const login: any = {
        params: { actor_type: "user", auth_provider: "emailpass" },
        body: { email: email.toUpperCase(), password: "x" },
        headers: {},
        query: {},
        socket: { remoteAddress: ip },
        scope: { resolve: () => ({ warn: () => undefined }) },
      }
      await authFailureLimit(login, out, () => undefined)
      out.statusCode = 401
      listeners.forEach((fn) => fn())
    }
    await new Promise((r) => setTimeout(r, 10))
    const h = harness(email, ip)
    expect(await checkStepUp(h.req, subject, PASSWORD)).toMatchObject({
      status: 429,
    })
  })

  it("counts every attempt against the per-IP auth limit", async () => {
    process.env.AUTH_IP_RATE_LIMIT = "2"
    const ip = "192.0.2.50"
    expect(
      (await checkStepUp(harness(fresh(), ip).req, subject, PASSWORD)).ok
    ).toBe(true)
    expect(
      (await checkStepUp(harness(fresh(), ip).req, subject, PASSWORD)).ok
    ).toBe(true)
    expect(
      await checkStepUp(harness(fresh(), ip).req, subject, PASSWORD)
    ).toMatchObject({
      status: 429,
    })
  })

  it("stepUp answers 429 with Retry-After, 401 step_up_failed, 401 step_up_required", async () => {
    const h = harness(fresh(), "192.0.2.60")
    const none = res()
    expect(await stepUp(h.req, none, subject, undefined)).toBe(false)
    expect(none.body.code).toBe("step_up_required")
    for (let i = 0; i < 3; i++) {
      const out = res()
      expect(await stepUp(h.req, out, subject, "wrong")).toBe(false)
      expect(out.statusCode).toBe(401)
      expect(out.body.code).toBe("step_up_failed")
    }
    const out = res()
    expect(await stepUp(h.req, out, subject, PASSWORD)).toBe(false)
    expect(out.statusCode).toBe(429)
    expect(out.headers["Retry-After"]).toBeDefined()
  })

  it("fails closed when the limiter store is down", async () => {
    process.env.REDIS_URL = "redis://127.0.0.1:1"
    const h = harness(fresh(), "192.0.2.70")
    expect(await checkStepUp(h.req, subject, PASSWORD)).toMatchObject({
      status: 429,
    })
  })
})
