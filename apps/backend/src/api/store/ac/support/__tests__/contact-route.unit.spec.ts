import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { POST } from "../contact/route"
import { RECEIVED, SUPPORT_CONTACT_PATH, keyStore } from "../shared"
import { ORDER_ACCESS_MODULE } from "../../../../../modules/order-access"
import { PRIVACY_REQUEST_MODULE } from "../../../../../modules/privacy-request"
import { SUPPORT_MODULE } from "../../../../../modules/support"
import {
  resetTestAckOutbox,
  testAckOutbox,
} from "../../../../../lib/support-intake/ack"
import { GOVERNANCE_PORT_KEY } from "../../../../../lib/ops/governance-port"

const mockHash = { boom: false }
jest.mock("../../../../../lib/support-intake/email", () => {
  const actual = jest.requireActual("../../../../../lib/support-intake/email")
  return {
    ...actual,
    emailHash: (...a: unknown[]) => {
      if (mockHash.boom) throw new Error("boom")
      return actual.emailHash(...a)
    },
  }
})

/**
 * POST /store/ac/support/contact with every service replaced by a fake
 * (R-032 coverage for src/api/store/ac). The HTTP spec runs it for real.
 * All data is synthetic.
 */

type World = {
  calls: string[]
  logger: Record<string, jest.Mock>
  govern: "allow" | "none"
}
let world: World
let ipSeq = 0

const scope = () => {
  const registry: Record<string, unknown> = {
    [ContainerRegistrationKeys.LOGGER]: world.logger,
    [ContainerRegistrationKeys.QUERY]: {
      graph: async (cfg: any) =>
        cfg.entity === "order_cart"
          ? { data: [{ order_id: "order_1" }] }
          : { data: [{ id: "order_1", sales_channel_id: "sc_a" }] },
    },
    [ORDER_ACCESS_MODULE]: {
      resolveAccess: async (ref: string, token: string) =>
        ref === "REF_GOOD" && token === "tok" ? "cart_1" : null,
    },
    [SUPPORT_MODULE]: {
      createCase: async () => (
        world.calls.push("createCase"),
        { id: "scase_1" }
      ),
      recordIdentity: async () => (world.calls.push("recordIdentity"), {}),
    },
    [PRIVACY_REQUEST_MODULE]: {
      recordContact: async () => (
        world.calls.push("recordContact"),
        { id: "icon_1" }
      ),
      createRequest: async () => (
        world.calls.push("createRequest"),
        { id: "preq_1", due_at: new Date("2027-01-10T00:00:00Z") }
      ),
      recordVerification: async () => (
        world.calls.push("recordVerification"),
        {}
      ),
      setAckOutcome: async (_s: string, _c: string, o: { reason: string }) => (
        world.calls.push(`ack:${o.reason}`),
        {}
      ),
    },
  }
  return {
    resolve: (k: string) => {
      if (k === GOVERNANCE_PORT_KEY) {
        if (world.govern === "none") throw new Error("not registered")
        return {
          authorize: async () => ({ decision: "allow", policy_version: "p" }),
          confirm: async () => undefined,
          isPaused: async () => false,
        }
      }
      return registry[k]
    },
  }
}

function req(body: unknown, channels: unknown = ["sc_a"], ip?: string) {
  return {
    body,
    headers: {},
    socket: { remoteAddress: ip ?? `203.0.113.${++ipSeq}` },
    publishable_key_context: { sales_channel_ids: channels },
    scope: scope(),
  } as any
}

function res() {
  const r: any = { headers: {} as Record<string, string> }
  r.setHeader = (k: string, v: string) => (r.headers[k] = v)
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}

const send = async (body: unknown, channels?: unknown, ip?: string) => {
  const r = res()
  await POST(req(body, channels, ip), r)
  return r
}

const valid = (over: Record<string, unknown> = {}) => ({
  email: `guest${++ipSeq}@example.test`,
  language: "nl",
  message: "Waar is mijn pakket?",
  ...over,
})

const logs = () =>
  Object.values(world.logger)
    .flatMap((m) => m.mock.calls.flat())
    .join("\n")

const saved = { ...process.env }

beforeEach(() => {
  world = {
    calls: [],
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    govern: "allow",
  }
  delete process.env.REDIS_URL
  process.env.SUPPORT_CONTACT_IP_RATE_LIMIT = "100"
  process.env.SUPPORT_CONTACT_EMAIL_RATE_LIMIT = "100"
  process.env.SUPPORT_ACK_TRANSPORT = "test"
  delete process.env.SUPPORT_EMAIL_HASH_KEY
  delete process.env.AC_ENVIRONMENT
  resetTestAckOutbox()
})
afterAll(() => {
  process.env = saved
})

describe("POST /store/ac/support/contact", () => {
  it("accepts a question with one uniform answer and no personal data in logs", async () => {
    const body = valid()
    const r = await send(body)
    expect([r.code, r.body]).toEqual([202, RECEIVED])
    expect(world.calls).toEqual(["createCase", "recordContact", "ack:sent"])
    expect(testAckOutbox).toHaveLength(1)
    expect(logs()).toContain("contact.received")
    expect(logs()).not.toContain(body.email)
    expect(logs()).not.toContain("pakket")
  })

  it("answers the same for verified, failed and privacy requests", async () => {
    const a = await send(valid({ order_ref: "REF_GOOD", token: "tok" }))
    const b = await send(valid({ order_ref: "REF_GOOD", token: "bad" }))
    const c = await send(
      valid({
        topic: "privacy_request",
        privacy_kind: "deletion",
        order_ref: "REF_GOOD",
        token: "tok",
      })
    )
    for (const r of [a, b, c]) expect([r.code, r.body]).toEqual([202, RECEIVED])
    expect(world.calls).toContain("recordVerification")
    expect(logs()).not.toContain("tok")
  })

  it("falls back to deny-all governance when none is bound", async () => {
    world.govern = "none"
    const r = await send(valid())
    expect(r.code).toBe(202)
    expect(world.calls).toContain("ack:governance_denied")
    expect(testAckOutbox).toHaveLength(0)
  })

  it("lets a filled honeypot through silently without creating anything", async () => {
    const r = await send(valid({ website: "http://spam.example" }))
    expect([r.code, r.body]).toEqual([202, RECEIVED])
    expect(world.calls).toEqual([])
    expect(logs()).toContain("contact.honeypot")
  })

  it("needs a key with exactly one store", async () => {
    for (const ch of [[], ["sc_a", "sc_b"], "sc_a", [42]]) {
      const r = await send(valid(), ch)
      expect([r.code, r.body.code]).toEqual([400, "store_scope_required"])
    }
    const noKey = req(valid())
    delete noKey.publishable_key_context
    const r = res()
    await POST(noKey, r)
    expect(r.code).toBe(400)
    expect(keyStore({})).toBeNull()
    expect(keyStore(null)).toBeNull()
    expect(SUPPORT_CONTACT_PATH).toBe("/store/ac/support/contact")
  })

  it("rejects invalid bodies with 400 and creates nothing", async () => {
    for (const b of [
      undefined,
      {},
      valid({ email: "nope" }),
      valid({ unknown: 1 }),
    ]) {
      const r = await send(b)
      expect([r.code, r.body.code]).toEqual([400, "invalid_request"])
    }
    expect(world.calls).toEqual([])
  })

  it("limits per IP before validation and per address hash after it", async () => {
    process.env.SUPPORT_CONTACT_IP_RATE_LIMIT = "2"
    const ip = "198.51.100.77"
    expect((await send({}, undefined, ip)).code).toBe(400)
    expect((await send({}, undefined, ip)).code).toBe(400)
    const limited = await send(valid(), undefined, ip)
    expect([limited.code, limited.body.code]).toEqual([429, "rate_limited"])
    expect(Number(limited.headers["Retry-After"])).toBeGreaterThan(0)

    process.env.SUPPORT_CONTACT_EMAIL_RATE_LIMIT = "1"
    const same = valid({ email: "repeat@example.test" })
    expect((await send(same)).code).toBe(202)
    // Same address (any case or spacing), another IP: limited by its hash.
    const again = await send({ ...same, email: " REPEAT@example.test " })
    expect(again.code).toBe(429)
  })

  it("limits per store after the per-address check, and creates nothing for the refused request", async () => {
    process.env.SUPPORT_CONTACT_STORE_RATE_LIMIT = "1"
    process.env.RATE_LIMIT_PREFIX = "contact-store-limit"
    try {
      expect((await send(valid())).code).toBe(202)
      world.calls.length = 0
      const limited = await send(valid())
      expect([limited.code, limited.body.code]).toEqual([429, "rate_limited"])
      expect(Number(limited.headers["Retry-After"])).toBeGreaterThan(0)
      expect(world.calls).toEqual([])
    } finally {
      delete process.env.SUPPORT_CONTACT_STORE_RATE_LIMIT
      delete process.env.RATE_LIMIT_PREFIX
    }
  })

  it("is unavailable, not unsafe, without the hash key outside development", async () => {
    process.env.AC_ENVIRONMENT = "production"
    const r = await send(valid())
    expect([r.code, r.body.code]).toEqual([503, "intake_unavailable"])
    expect(world.calls).toEqual([])
    expect(logs()).toContain("contact.hash_key_missing")
  })

  it("rethrows unexpected hashing errors", async () => {
    mockHash.boom = true
    try {
      await expect(POST(req(valid()), res())).rejects.toThrow("boom")
    } finally {
      mockHash.boom = false
    }
  })
})
