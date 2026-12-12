import { Modules } from "@medusajs/framework/utils"
const mockPorts = jest.fn()

jest.mock("../../../../../lib/overview/medusa", () => ({
  containerOverviewPorts: (...a: unknown[]) => mockPorts(...a),
}))
jest.mock("../../../../../lib/rate-limit", () => {
  const actual = jest.requireActual("../../../../../lib/rate-limit")
  return {
    ...actual,
    rateLimit: (o: unknown) => (
      ((globalThis as any).__ovLimiter = o),
      () => undefined
    ),
  }
})
import * as route from "../route"
const limiterOptions = () => (globalThis as any).__ovLimiter

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const listUsers = jest.fn()
const req = (over: Record<string, unknown> = {}) =>
  ({
    query: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: {
      resolve: (k: string) => (k === Modules.USER ? { listUsers } : null),
    },
    ...over,
  }) as any

beforeEach(() => {
  jest.resetAllMocks()
  listUsers.mockResolvedValue([{ id: "user_1" }])
})

describe("GET /admin/ac/overview", () => {
  it("403 for an API key and for a deleted user", async () => {
    const a = res()
    await route.GET(
      req({ auth_context: { actor_type: "api-key", actor_id: "k" } }),
      a
    )
    expect(a.statusCode).toBe(403)
    listUsers.mockResolvedValue([])
    const b = res()
    await route.GET(req(), b)
    expect(b.statusCode).toBe(403)
  })
  it("400 for unknown query keys (no store switching through the query)", async () => {
    const r = res()
    await route.GET(req({ query: { store_id: "x" } }), r)
    expect(r.statusCode).toBe(400)
  })
  it("API key gets 403 before the query is parsed (L6)", async () => {
    const r = res()
    await route.GET(
      req({
        auth_context: { actor_type: "api-key", actor_id: "k" },
        query: { bad: "1" },
      }),
      r
    )
    expect(r.statusCode).toBe(403)
  })
  it("answers 200 with the built overview for an admin user", async () => {
    mockPorts.mockReturnValue({
      now: () => new Date("2026-12-12T12:00:00Z"),
      listStores: async () => [],
      alerts: async () => [],
      pauses: async () => [],
    })
    const r = res()
    await route.GET(req(), r)
    expect(r.statusCode).toBe(200)
    expect(r.body.overview.stores).toEqual([])
  })
  it("limiter is configured fail closed, 30 per window, keyed by client ip", () => {
    expect(limiterOptions()).toMatchObject({
      name: "overview_admin_ip",
      failMode: "closed",
    })
    expect(limiterOptions().limit()).toBe(30)
    process.env.OVERVIEW_ADMIN_RATE_LIMIT = "5"
    expect(limiterOptions().limit()).toBe(5)
    delete process.env.OVERVIEW_ADMIN_RATE_LIMIT
  })
})
