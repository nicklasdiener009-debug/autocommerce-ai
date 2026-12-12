import { SUPPORT_MODULE } from "../../../../../modules/support"
import { PRIVACY_REQUEST_MODULE } from "../../../../../modules/privacy-request"
import { POST as send } from "../cases/[id]/drafts/[message_id]/send/route"

/** AG-010-36 route guards (the send rules are tested in lib/support). */

const svc = {
  getCase: jest.fn(),
  beginReplySend: jest.fn(),
  finishReplySend: jest.fn(),
}
const privacy = { contactForCase: jest.fn() }
const users = { listUsers: jest.fn() }
const channels = { listSalesChannels: jest.fn() }
const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (over: Record<string, unknown> = {}, store = "store_1") =>
  ({
    params: { id: "case_1", message_id: "msg_1" },
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    get: (h: string) => (h === "x-ac-store-id" ? store : undefined),
    scope: {
      resolve: (k: string) => {
        const m: Record<string, unknown> = {
          [SUPPORT_MODULE]: svc,
          [PRIVACY_REQUEST_MODULE]: privacy,
          user: users,
          sales_channel: channels,
          query: { graph: jest.fn() },
        }
        if (k in m) return m[k]
        throw new Error(`not registered: ${k}`)
      },
    },
    ...over,
  }) as any

beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
  channels.listSalesChannels.mockResolvedValue([{ id: "store_1" }])
})

describe("POST .../drafts/:message_id/send", () => {
  it("a secret API key gets 403 and nothing is read", async () => {
    const r = res()
    await send(
      req({ auth_context: { actor_type: "api-key", actor_id: "k" } }),
      r
    )
    expect(r.statusCode).toBe(403)
    expect(svc.getCase).not.toHaveBeenCalled()
  })

  it("a deleted admin user gets 403", async () => {
    users.listUsers.mockResolvedValue([])
    const r = res()
    await send(req(), r)
    expect(r.statusCode).toBe(403)
  })

  it("needs a store scope", async () => {
    const r = res()
    await send(req({ get: () => undefined }), r)
    expect(r.statusCode).toBe(400)
    expect(r.body.code).toBe("store_scope_required")
  })

  it("refuses unknown body fields (no address or text from the client)", async () => {
    for (const body of [
      { to: "x@example.test" },
      { body: "other text" },
      { confirm_injection_review: "true" },
    ]) {
      const r = res()
      await send(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(svc.getCase).not.toHaveBeenCalled()
  })

  it("malformed ids answer 404", async () => {
    const r = res()
    await send(req({ params: { id: "case_1", message_id: "../x" } }), r)
    expect(r.statusCode).toBe(404)
  })

  it("with no governance module bound, everything counts as paused (fail closed)", async () => {
    svc.getCase.mockResolvedValue({
      id: "case_1",
      store_id: "store_1",
      market: null,
      language: "en",
      status: "open",
      order_id: null,
      identity_state: "none",
      signals: [],
      escalation_reasons: [],
      sender_matches_order: null,
      messages: [
        { id: "msg_1", direction: "outbound_approved", body: "Thanks, noted." },
      ],
      events: [],
    })
    privacy.contactForCase.mockResolvedValue({
      id: "icon_1",
      email: "buyer@example.test",
      email_hash: require("../../../../../lib/support-intake/email").emailHash(
        "buyer@example.test"
      ),
      erased_at: null,
    })
    const r = res()
    await send(req(), r)
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe("paused")
    expect(svc.beginReplySend).not.toHaveBeenCalled()
  })
})
