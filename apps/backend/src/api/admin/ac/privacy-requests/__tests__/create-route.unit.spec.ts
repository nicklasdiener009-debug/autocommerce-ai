import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { POST } from "../route"
import { PRIVACY_REQUEST_MODULE } from "../../../../../modules/privacy-request"
import { PrivacyRequestError } from "../../../../../modules/privacy-request/rules"
import { SUPPORT_MODULE } from "../../../../../modules/support"

/**
 * Admin POST /admin/ac/privacy-requests failure paths (review IR-W2-01 L4):
 * three modules without a shared transaction, so a case opened before a
 * failure is flagged for a person. Fakes only; synthetic data.
 */

type World = {
  calls: string[]
  failAt: string | null
  flagFails: boolean
  warn: jest.Mock
}
let world: World

const fail = (step: string) => {
  if (world.failAt === step)
    throw new PrivacyRequestError("contact_exists", 409, "synthetic failure")
}

function req() {
  const registry: Record<string, unknown> = {
    [Modules.SALES_CHANNEL]: {
      listSalesChannels: async () => [{ id: "sc_a" }],
    },
    [ContainerRegistrationKeys.LOGGER]: { warn: world.warn },
    [SUPPORT_MODULE]: {
      createCase: async () => (
        world.calls.push("createCase"),
        { id: "scase_1" }
      ),
      addInternalNote: async () => {
        world.calls.push("note")
        if (world.flagFails) throw new Error("down")
      },
      escalateCase: async () => world.calls.push("escalate"),
    },
    [PRIVACY_REQUEST_MODULE]: {
      recordContact: async () => (
        fail("contact"),
        world.calls.push("contact"),
        { id: "icon_1" }
      ),
      createRequest: async () => (
        fail("request"),
        world.calls.push("request"),
        { id: "preq_1" }
      ),
    },
  }
  return {
    body: {
      kind: "access",
      email: "a@example.test",
      language: "en",
      details: "Synthetic",
    },
    query: {},
    params: {},
    get: (h: string) => (h === "x-ac-store-id" ? "sc_a" : undefined),
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: { resolve: (k: string) => registry[k] },
  } as any
}

function res() {
  const r: any = {}
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}

beforeEach(() => {
  world = { calls: [], failAt: null, flagFails: false, warn: jest.fn() }
})

describe("POST /admin/ac/privacy-requests", () => {
  it("creates case, contact and request", async () => {
    const r = res()
    await POST(req(), r)
    expect(r.code).toBe(201)
    expect(world.calls).toEqual(["createCase", "contact", "request"])
  })

  it("flags the opened case when a later step fails", async () => {
    for (const step of ["contact", "request"]) {
      world.calls = []
      world.failAt = step
      const r = res()
      await POST(req(), r)
      expect([r.code, r.body.code]).toEqual([409, "contact_exists"])
      expect(world.calls.slice(-2)).toEqual(["note", "escalate"])
    }
  })

  it("logs ids only when flagging fails, and still answers the error", async () => {
    world.failAt = "contact"
    world.flagFails = true
    const r = res()
    await POST(req(), r)
    expect(r.code).toBe(409)
    const line = world.warn.mock.calls[0][0] as string
    expect(line).toContain("orphan_case_unflagged")
    expect(line).toContain("case_id=scase_1")
    expect(line).not.toContain("a@example.test")
  })
})
