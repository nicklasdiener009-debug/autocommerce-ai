import { SupportError } from "../../../../../modules/support/errors"
import { SUPPORT_MODULE } from "../../../../../modules/support"
import { POST as closeCase } from "../cases/[id]/close/route"
import { POST as resolveCase } from "../cases/[id]/resolve/route"
import { GET as queueRoute } from "../queue/route"

// B114-05: close, resolve and the hand-off queue had no route-level test.
const svc = {
  closeCase: jest.fn(),
  resolveCase: jest.fn(),
  escalatedQueue: jest.fn(),
}
const users = { listUsers: jest.fn() }
const channels = { listSalesChannels: jest.fn() }
const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const NONE = null
const req = (
  over: Record<string, unknown> = {},
  store: string | null = "store_1",
  actor: unknown = { actor_type: "user", actor_id: "user_1" }
) =>
  ({
    params: { id: "case_1" },
    query: {},
    body: {},
    auth_context: actor,
    get: (h: string) => (h === "x-ac-store-id" ? (store ?? undefined) : undefined),
    scope: {
      resolve: (k: string) =>
        ({
          [SUPPORT_MODULE]: svc,
          user: users,
          sales_channel: channels,
        })[k],
    },
    ...over,
  }) as any

beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
  channels.listSalesChannels.mockResolvedValue([{ id: "store_1" }])
})

describe.each([
  ["close", closeCase, "closeCase"],
  ["resolve", resolveCase, "resolveCase"],
] as const)("POST %s", (_n, route, method) => {
  it("passes the store, case id and the verified admin as actor", async () => {
    svc[method].mockResolvedValue({ id: "case_1", status: "x" })
    const r = res()
    await route(req(), r)
    expect(r.statusCode).toBe(200)
    expect(r.body).toEqual({ case: { id: "case_1", status: "x" } })
    expect(svc[method]).toHaveBeenCalledWith("store_1", "case_1", {
      type: "admin",
      id: "user_1",
    })
  })

  it("403 for an API key, anonymous caller or deleted user, before store and module", async () => {
    for (const actor of [
      { actor_type: "api-key", actor_id: "apk_1" },
      undefined,
      { actor_type: "user", actor_id: "user_gone" },
    ]) {
      users.listUsers.mockResolvedValue([])
      const r = res()
      await route(req({}, "store_1", actor), r)
      expect(r.statusCode).toBe(403)
    }
    expect(channels.listSalesChannels).not.toHaveBeenCalled()
    expect(svc[method]).not.toHaveBeenCalled()
  })

  it("400 without a store header, 404 for an unknown store, module untouched", async () => {
    const a = res()
    await route(req({}, NONE), a)
    expect(a.statusCode).toBe(400)
    channels.listSalesChannels.mockResolvedValue([])
    const b = res()
    await route(req(), b)
    expect(b.statusCode).toBe(404)
    expect(svc[method]).not.toHaveBeenCalled()
  })

  it("404 for a malformed case id, 400 for a non-empty body", async () => {
    const a = res()
    await route(req({ params: { id: "bad id!" } }), a)
    expect(a.statusCode).toBe(404)
    const b = res()
    await route(req({ body: { status: "closed" } }), b)
    expect(b.statusCode).toBe(400)
    expect(svc[method]).not.toHaveBeenCalled()
  })

  it("maps invalid_transition (409) and not_found (404, other store's case) from the module", async () => {
    for (const [code, status] of [
      ["invalid_transition", 409],
      ["case_not_found", 404],
    ] as const) {
      svc[method].mockRejectedValueOnce(new SupportError(code, status, "no"))
      const r = res()
      await route(req(), r)
      expect(r.statusCode).toBe(status)
      expect(r.body.code).toBe(code)
    }
  })

  it("rethrows unexpected errors instead of answering them", async () => {
    svc[method].mockRejectedValueOnce(new Error("db down"))
    await expect(route(req(), res())).rejects.toThrow("db down")
  })
})

describe("GET queue", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: "case_1",
    store_id: "store_1",
    status: "escalated",
    priority: "high",
    category: "payment",
    language: "nl",
    channel: "email",
    market: "nl",
    escalation_reasons: ["manual_review"],
    signals: [],
    identity_state: "unverified",
    assigned_to: null,
    created_at: new Date(Date.now() - 90 * 60_000),
    updated_at: new Date(),
    inbound_text:
      "Mail jan@voorbeeld.nl of bel +31 6 12345678. " + "kapot ".repeat(400),
    ...over,
  })

  it("400 without a store; invalid filter or paging is 400 and the module is not called", async () => {
    const a = res()
    await queueRoute(req({}, NONE), a)
    expect(a.statusCode).toBe(400)
    for (const query of [
      { reason: "not_a_reason" },
      { limit: "0" },
      { limit: "100000" },
      { offset: "-1" },
      { extra: "1" },
    ]) {
      const r = res()
      await queueRoute(req({ query }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(svc.escalatedQueue).not.toHaveBeenCalled()
  })

  it("passes the store and paging separately from the filter", async () => {
    svc.escalatedQueue.mockResolvedValue({
      count: 0,
      awaiting_classification: 3,
      cases: [],
    })
    const r = res()
    await queueRoute(
      req({ query: { reason: "complaint", limit: "5", offset: "10" } }),
      r
    )
    expect(r.statusCode).toBe(200)
    expect(svc.escalatedQueue).toHaveBeenCalledWith(
      "store_1",
      { reason: "complaint" },
      { limit: 5, offset: 10 }
    )
    expect(r.body).toMatchObject({
      count: 0,
      awaiting_classification: 3,
      limit: 5,
      offset: 10,
      queue: [],
    })
  })

  it("never returns the full customer text, only a bounded excerpt; waiting time from created_at", async () => {
    svc.escalatedQueue.mockResolvedValue({
      count: 2,
      awaiting_classification: 0,
      cases: [
        row(),
        row({
          id: "case_2",
          created_at: new Date(Date.now() + 3_600_000),
          inbound_text: "kort",
        }),
      ],
    })
    const r = res()
    await queueRoute(req(), r)
    const [a, b] = r.body.queue
    expect(a).not.toHaveProperty("inbound_text")
    expect(JSON.stringify(r.body)).not.toContain("kapot ".repeat(100))
    expect(a.text_excerpt).not.toContain("jan@voorbeeld.nl")
    expect(a.text_excerpt).not.toContain("12345678")
    expect(a.text_truncated).toBe(true)
    expect(a.text_excerpt.length).toBeLessThanOrEqual(300)
    expect(a.waiting_minutes).toBeGreaterThanOrEqual(90)
    expect(a.waiting_minutes).toBeLessThan(92)
    expect(a.reasons).toEqual(["manual_review"])
    // A created_at in the future (clock skew) never gives a negative wait.
    expect(b.waiting_minutes).toBe(0)
    expect(b.text_excerpt).toBe("kort")
    expect(b.text_truncated).toBe(false)
  })

  it("maps module errors, rethrows unknown ones", async () => {
    svc.escalatedQueue.mockRejectedValueOnce(
      new SupportError("forbidden", 403, "no")
    )
    const a = res()
    await queueRoute(req(), a)
    expect(a.statusCode).toBe(403)
    svc.escalatedQueue.mockRejectedValueOnce(new Error("boom"))
    await expect(queueRoute(req(), res())).rejects.toThrow("boom")
  })
})
