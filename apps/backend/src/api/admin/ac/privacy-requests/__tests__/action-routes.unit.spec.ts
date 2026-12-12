import { PRIVACY_REQUEST_MODULE } from "../../../../../modules/privacy-request"
import {
  PrivacyRequestError,
  REJECT_REASONS,
  RESOLUTIONS,
} from "../../../../../modules/privacy-request/rules"
import { MARKETING_OPS_MODULE } from "../../../../../modules/marketing-ops"
import { SUPPORT_MODULE, SupportError } from "../../../../../modules/support"
import { EmailHashKeyMissing } from "../../../../../lib/support-intake/email"
import {
  completeBody,
  createBody,
  hashReady,
  pathId,
  sendError,
  listQuery,
  ORDER_PERSONAL_FIELDS,
} from "../shared"
import { GET as list } from "../route"
import { GET as getOne } from "../[id]/route"
import { POST as start } from "../[id]/start/route"
import { POST as reject } from "../[id]/reject/route"
import { POST as verify } from "../[id]/verify/route"
import { POST as complete } from "../[id]/complete/route"
import { POST as exportRoute } from "../[id]/export/route"

const hashKey = jest.fn()
const checkOrderToken = jest.fn()
jest.mock("../../../../../lib/support-intake/email", () => ({
  ...jest.requireActual("../../../../../lib/support-intake/email"),
  emailHashKey: (...a: unknown[]) => hashKey(...a),
  emailHash: (e: string) => `hash(${e})`,
}))
jest.mock("../../../../../lib/support-intake/requester", () => ({
  checkOrderToken: (...a: unknown[]) => checkOrderToken(...a),
  medusaOrderWithEmail: () => "orderForCart",
}))

const privacy = {
  listRequests: jest.fn(),
  getRequest: jest.fn(),
  startRequest: jest.fn(),
  rejectRequest: jest.fn(),
  recordVerification: jest.fn(),
  completeRequest: jest.fn(),
  exportContacts: jest.fn(),
  exportRequests: jest.fn(),
  erasureTargets: jest.fn(),
}
const support = { getCase: jest.fn(), eraseRequester: jest.fn() }
const marketing = { consentHistory: jest.fn() }
const users = { listUsers: jest.fn() }
const channels = { listSalesChannels: jest.fn() }
const orderAccess = { resolveAccess: jest.fn() }
const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: { id: "pr_1" },
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    get: (h: string) => (h === "x-ac-store-id" ? "store_1" : undefined),
    scope: {
      resolve: (k: string) =>
        ({
          [PRIVACY_REQUEST_MODULE]: privacy,
          [SUPPORT_MODULE]: support,
          [MARKETING_OPS_MODULE]: marketing,
          user: users,
          sales_channel: channels,
          order_access: orderAccess,
          query: {},
        })[k],
    },
    ...over,
  }) as any
const apiKey = { actor_type: "api-key", actor_id: "apk_1" }
const admin = { type: "admin", id: "user_1" }

beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
  channels.listSalesChannels.mockResolvedValue([{ id: "store_1" }])
})

describe("shared", () => {
  it("pathId and sendError", () => {
    expect(pathId("pr_1")).toBe("pr_1")
    expect(pathId("a b")).toBeUndefined()
    expect(pathId(undefined)).toBeUndefined()
    for (const e of [
      new PrivacyRequestError("x", 409, "m"),
      new SupportError("y", 404, "m"),
    ]) {
      const r = res()
      sendError(r, e)
      expect(r.statusCode).toBe(e.status)
    }
    expect(() => sendError(res(), new Error("x"))).toThrow()
  })

  it("hashReady answers 503 hash_key_missing, and rethrows other failures", () => {
    hashKey.mockReturnValueOnce("k")
    expect(hashReady(res())).toBe(true)
    hashKey.mockImplementationOnce(() => {
      throw new EmailHashKeyMissing()
    })
    const r = res()
    expect(hashReady(r)).toBe(false)
    expect(r.statusCode).toBe(503)
    expect(r.body.code).toBe("hash_key_missing")
    hashKey.mockImplementationOnce(() => {
      throw new Error("other")
    })
    expect(() => hashReady(res())).toThrow("other")
  })

  it("schemas: e-mail is trimmed and lower-cased, bad forms rejected; resolution and reasons are fixed lists", () => {
    const base = { kind: "access", language: "nl", details: "please" }
    expect(createBody.parse({ ...base, email: "  A@Example.COM " }).email).toBe(
      "a@example.com"
    )
    for (const email of [
      "a",
      "a@b",
      "a b@c.nl",
      "<a>@c.nl",
      "x@y.z",
      "a@b.c.d e",
    ])
      expect(createBody.safeParse({ ...base, email }).success).toBe(false)
    expect(
      createBody.safeParse({
        ...base,
        email: "a@b.nl",
        details: "x".repeat(5001),
      }).success
    ).toBe(false)
    expect(
      createBody.safeParse({ ...base, email: "a@b.nl", kind: "sale" }).success
    ).toBe(false)
    expect(completeBody.safeParse({ resolution: RESOLUTIONS[0] }).success).toBe(
      true
    )
    expect(
      completeBody.safeParse({ resolution: "deleted_everything" }).success
    ).toBe(false)
    expect(
      completeBody.safeParse({
        resolution: "corrected",
        corrected_email: "nope",
      }).success
    ).toBe(false)
    expect(listQuery.safeParse({ overdue: "yes" }).success).toBe(false)
    expect(ORDER_PERSONAL_FIELDS).toContain("email")
  })
})

describe("reads", () => {
  it("list: needs the store header, converts overdue to a boolean, never passes it as a status", async () => {
    privacy.listRequests.mockResolvedValue({ requests: [], count: 0 })
    let r = res()
    await list(req({ query: { overdue: "true", kind: "access" } }), r)
    expect(privacy.listRequests).toHaveBeenCalledWith(
      "store_1",
      { kind: "access", overdue: true },
      { limit: 50, offset: 0 }
    )
    await list(req({ query: {} }), res())
    expect(privacy.listRequests.mock.calls[1][1]).toEqual({ overdue: false })
    r = res()
    await list(req({ get: () => undefined }), r)
    expect(r.statusCode).toBe(400)
    r = res()
    await list(req({ query: { limit: "101" } }), r)
    expect(r.statusCode).toBe(400)
  })

  it("get: another store's request is the module's 404", async () => {
    privacy.getRequest.mockRejectedValue(
      new PrivacyRequestError("request_not_found", 404, "no")
    )
    let r = res()
    await getOne(req(), r)
    expect(privacy.getRequest).toHaveBeenCalledWith("store_1", "pr_1")
    expect(r.statusCode).toBe(404)
    r = res()
    await getOne(req({ params: { id: "a b" } }), r)
    expect(r.statusCode).toBe(404)
  })
})

describe("decisions need a signed-in admin user (403 before any store or module call)", () => {
  const cases: [string, any, Record<string, unknown>][] = [
    ["start", start, {}],
    ["reject", reject, { reason: REJECT_REASONS[0] }],
    ["complete", complete, { resolution: RESOLUTIONS[0] }],
    ["export", exportRoute, {}],
  ]
  it.each(cases)("%s", async (_n, route, body) => {
    for (const auth_context of [apiKey, undefined]) {
      const r = res()
      await route(req({ body, auth_context }), r)
      expect(r.statusCode).toBe(403)
    }
    users.listUsers.mockResolvedValue([])
    const r = res()
    await route(req({ body }), r)
    expect(r.statusCode).toBe(403)
    expect(channels.listSalesChannels).not.toHaveBeenCalled()
    for (const f of Object.values(privacy)) expect(f).not.toHaveBeenCalled()
  })

  it.each(cases)(
    "%s: bad id 404, unexpected body key 400",
    async (_n, route, body) => {
      let r = res()
      await route(req({ params: { id: "a b" }, body }), r)
      expect(r.statusCode).toBe(404)
      r = res()
      await route(req({ body: { ...body, extra: 1 } }), r)
      expect(r.statusCode).toBe(400)
    }
  )
})

describe("start, reject, complete", () => {
  it("start and reject pass the verified admin identity", async () => {
    privacy.startRequest.mockResolvedValue({
      id: "pr_1",
      status: "in_progress",
    })
    let r = res()
    await start(req(), r)
    expect(privacy.startRequest).toHaveBeenCalledWith("store_1", "pr_1", admin)
    expect(r.body.request.status).toBe("in_progress")
    privacy.startRequest.mockRejectedValueOnce(
      new PrivacyRequestError("not_verified", 409, "verify first")
    )
    r = res()
    await start(req(), r)
    expect(r.statusCode).toBe(409)
    privacy.rejectRequest.mockResolvedValue({ id: "pr_1" })
    await reject(req({ body: { reason: REJECT_REASONS[1] } }), res())
    expect(privacy.rejectRequest).toHaveBeenCalledWith(
      "store_1",
      "pr_1",
      REJECT_REASONS[1],
      admin
    )
    r = res()
    await reject(req({ body: { reason: "dislike" } }), r)
    expect(r.statusCode).toBe(400)
  })

  it("complete without a corrected address never hashes; with one it passes the hash", async () => {
    privacy.completeRequest.mockResolvedValue({ id: "pr_1" })
    privacy.erasureTargets.mockResolvedValue({ case_ids: ["c1"] })
    support.eraseRequester.mockResolvedValue({ redacted: 2 })
    await complete(req({ body: { resolution: "contact_data_erased" } }), res())
    // erasure targets are read under the request lock and redacted before
    // and after completion (IR-W2-50 F2)
    expect(privacy.completeRequest.mock.calls[0][2]).toEqual({
      resolution: "contact_data_erased",
      erasure: { case_ids: ["c1"], messages_redacted: 2 },
    })
    expect(support.eraseRequester).toHaveBeenCalledTimes(2)
    expect(hashKey).not.toHaveBeenCalled()
    hashKey.mockReturnValue("k")
    await complete(
      req({
        body: { resolution: "corrected", corrected_email: "New@Example.nl" },
      }),
      res()
    )
    expect(privacy.completeRequest.mock.calls[1][2]).toEqual({
      resolution: "corrected",
      corrected_email: "new@example.nl",
      corrected_email_hash: "hash(new@example.nl)",
    })
    expect(privacy.completeRequest.mock.calls[1][3]).toEqual(admin)
  })

  it("complete with a corrected address and no hash key is 503 and changes nothing", async () => {
    hashKey.mockImplementation(() => {
      throw new EmailHashKeyMissing()
    })
    const r = res()
    await complete(
      req({
        body: { resolution: "corrected", corrected_email: "n@example.nl" },
      }),
      r
    )
    expect(r.statusCode).toBe(503)
    expect(privacy.completeRequest).not.toHaveBeenCalled()
  })

  it("complete refusals (e.g. export required first) keep their code", async () => {
    privacy.completeRequest.mockRejectedValue(
      new PrivacyRequestError("export_required", 409, "generate the export")
    )
    const r = res()
    await complete(req({ body: { resolution: "export_provided" } }), r)
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe("export_required")
  })
})

describe("verify", () => {
  const body = { order_ref: "ord", token: "SECRET-TOKEN" }
  beforeEach(() => hashKey.mockReturnValue("k"))

  it("needs no admin user but does need store, id and a valid body", async () => {
    for (const [over, status] of [
      [{ get: () => undefined }, 400],
      [{ params: { id: "a b" }, body }, 404],
      [{ body: {} }, 400],
      [{ body: { ...body, extra: 1 } }, 400],
      [{ body: { order_ref: "o", token: "t".repeat(257) } }, 400],
    ] as const) {
      const r = res()
      await verify(req({ body, ...over }), r)
      expect(r.statusCode).toBe(status)
    }
    expect(checkOrderToken).not.toHaveBeenCalled()
  })

  it("503 without a hash key, before any lookup", async () => {
    hashKey.mockImplementation(() => {
      throw new EmailHashKeyMissing()
    })
    const r = res()
    await verify(req({ body }), r)
    expect(r.statusCode).toBe(503)
    expect(privacy.getRequest).not.toHaveBeenCalled()
  })

  it("another store's request is 404 before the token is checked", async () => {
    privacy.getRequest.mockRejectedValue(
      new PrivacyRequestError("request_not_found", 404, "no")
    )
    const r = res()
    await verify(req({ body }), r)
    expect(r.statusCode).toBe(404)
    expect(checkOrderToken).not.toHaveBeenCalled()
    expect(privacy.recordVerification).not.toHaveBeenCalled()
  })

  it("reports only verified or not and never echoes the token", async () => {
    privacy.getRequest.mockResolvedValue({})
    checkOrderToken.mockResolvedValue({ ok: false })
    privacy.recordVerification.mockResolvedValue({
      id: "pr_1",
      status: "received",
    })
    let r = res()
    await verify(req({ body }), r)
    expect(r.body.verified).toBe(false)
    expect(JSON.stringify(r.body)).not.toContain("SECRET-TOKEN")
    expect(checkOrderToken.mock.calls[0][1]).toEqual(body)
    expect(checkOrderToken.mock.calls[0][2]).toBe("store_1")
    privacy.recordVerification.mockResolvedValue({
      id: "pr_1",
      status: "verified",
    })
    // a secret API key may not verify (SEC-0915-23): 403, nothing recorded
    r = res()
    await verify(req({ body, auth_context: apiKey }), r)
    expect(r.statusCode).toBe(403)
    expect(privacy.recordVerification).toHaveBeenCalledTimes(1)
    r = res()
    await verify(req({ body }), r)
    expect(r.body.verified).toBe(true)
    expect(privacy.recordVerification.mock.calls[1][3]).toEqual(admin)
  })
})

describe("export", () => {
  beforeEach(() => {
    marketing.consentHistory.mockResolvedValue([])
    privacy.exportRequests.mockResolvedValue([])
  })
  const contacts = [{ case_id: "c1" }, { case_id: "c1" }, { case_id: "c2" }]
  it("returns only inbound messages of linked cases, once per case, and skips cases that vanished", async () => {
    privacy.exportContacts.mockResolvedValue({
      request: { id: "pr_1", export_generated_at: "t", order_id: "o_1" },
      contacts,
    })
    support.getCase.mockImplementation(async (_s: string, id: string) => {
      if (id === "c2") throw new SupportError("case_not_found", 404, "gone")
      return {
        id,
        created_at: "t0",
        channel: "email",
        language: "nl",
        status: "open",
        internal_secret: "x",
        messages: [
          { direction: "inbound", created_at: "t1", body: "my words" },
          { direction: "outbound_draft", created_at: "t2", body: "draft text" },
          { direction: "internal_note", created_at: "t3", body: "staff note" },
        ],
      }
    })
    const r = res()
    await exportRoute(req(), r)
    expect(support.getCase).toHaveBeenCalledTimes(2)
    const e = r.body.export
    expect(e.support_cases).toEqual([
      {
        id: "c1",
        created_at: "t0",
        channel: "email",
        language: "nl",
        status: "open",
        inbound_messages: [{ created_at: "t1", body: "my words" }],
      },
    ])
    expect(JSON.stringify(e)).not.toMatch(
      /draft text|staff note|internal_secret/
    )
    expect(e.order).toMatchObject({
      order_id: "o_1",
      fields_held_in_medusa: ORDER_PERSONAL_FIELDS,
    })
    expect(privacy.exportContacts).toHaveBeenCalledWith(
      "store_1",
      "pr_1",
      admin
    )
  })

  it("no order id means order is null; other support errors propagate as their status", async () => {
    privacy.exportContacts.mockResolvedValue({
      request: { id: "pr_1", order_id: null },
      contacts: [{ case_id: "c1" }],
    })
    support.getCase.mockResolvedValueOnce({ id: "c1", messages: [] })
    let r = res()
    await exportRoute(req(), r)
    expect(r.body.export.order).toBeNull()
    support.getCase.mockRejectedValueOnce(
      new SupportError("store_mismatch", 403 as any, "no")
    )
    r = res()
    await exportRoute(req(), r)
    expect(r.statusCode).toBe(403)
    support.getCase.mockRejectedValueOnce(new Error("db"))
    await expect(exportRoute(req(), res())).rejects.toThrow("db")
  })

  it("an export on a request that is not in progress is refused by the module", async () => {
    privacy.exportContacts.mockRejectedValue(
      new PrivacyRequestError("invalid_status", 409, "not in progress")
    )
    const r = res()
    await exportRoute(req(), r)
    expect(r.statusCode).toBe(409)
    expect(support.getCase).not.toHaveBeenCalled()
  })
})
