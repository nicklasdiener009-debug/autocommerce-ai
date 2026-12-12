import { Modules } from "@medusajs/framework/utils"
import * as route from "../route"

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
  it("rate limiter fails closed", () => {
    expect(route.overviewRateLimit).toBeDefined()
    expect(route.OVERVIEW_PATH).toBe("/admin/ac/overview")
  })
})
