import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { GET } from "../[kind]/route"

/**
 * B156-07: owner CSV exports are for signed-in admin users only. A secret
 * API key (or a token of a deleted user) gets 403 before anything is read.
 */
function call(auth: Record<string, string> | undefined, users: unknown[] = []) {
  const graph = jest.fn().mockResolvedValue({ data: [] })
  const listUsers = jest.fn().mockResolvedValue(users)
  const r: any = { headers: {} }
  r.setHeader = (k: string, v: string) => void (r.headers[k] = v)
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  r.send = (b: unknown) => ((r.body = b), r)
  const req: any = {
    params: { kind: "orders" },
    query: { store_id: "sc_export_a" },
    auth_context: auth,
    scope: {
      resolve: (k: string) =>
        k === Modules.USER
          ? { listUsers }
          : k === ContainerRegistrationKeys.QUERY
            ? { graph }
            : {},
    },
  }
  return { r, graph, run: () => GET(req, r) }
}

describe("GET /admin/ac/exports/:kind (B156-07)", () => {
  it("a secret API key gets 403 and no order is read", async () => {
    const c = call({ actor_type: "api-key", actor_id: "apk_01EXPORTKEY" })
    await c.run()
    expect(c.r.code).toBe(403)
    expect(c.graph).not.toHaveBeenCalled()
  })

  it("a token of a user that no longer exists gets 403", async () => {
    const c = call({ actor_type: "user", actor_id: "user_01GONE" }, [])
    await c.run()
    expect(c.r.code).toBe(403)
    expect(c.graph).not.toHaveBeenCalled()
  })

  it("an unknown kind asked with an API key is still 403, not 404", async () => {
    const c = call({ actor_type: "api-key", actor_id: "apk_01EXPORTKEY" })
    ;(c as any).r.code = undefined
    await GET(
      {
        params: { kind: "customers" },
        query: {},
        auth_context: { actor_type: "api-key", actor_id: "apk_01EXPORTKEY" },
        scope: { resolve: () => ({ listUsers: async () => [] }) },
      } as any,
      c.r
    )
    expect(c.r.code).toBe(403)
  })

  it("a signed-in admin user gets the CSV", async () => {
    const c = call({ actor_type: "user", actor_id: "user_01OWNER" }, [
      { id: "user_01OWNER" },
    ])
    await c.run()
    expect(c.graph).toHaveBeenCalledTimes(1)
    expect(c.r.code).toBe(200)
    expect(c.r.headers["Content-Type"]).toMatch(/text\/csv/)
  })
})
