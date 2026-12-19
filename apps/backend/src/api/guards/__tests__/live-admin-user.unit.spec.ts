import { liveAdminUser } from "../admin-auth"

// B171-13: Medusa marks GET /admin/feature-flags public (AUTHENTICATE =
// false); the dashboard calls it before login. Only that read passes
// without credentials; every other admin route still fails closed (401).
function run(method: string, url: string, auth?: unknown) {
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  const req: any = { method, originalUrl: url, path: url }
  if (auth) req.auth_context = auth
  return liveAdminUser(req, res, next).then(() => ({ res, next }))
}

describe("liveAdminUser", () => {
  it("passes the public feature-flags read without credentials", async () => {
    const { res, next } = await run("GET", "/admin/feature-flags")
    expect(next).toHaveBeenCalledWith()
    expect(res.status).not.toHaveBeenCalled()
  })

  it.each([
    ["GET", "/admin/orders"],
    ["POST", "/admin/feature-flags"],
    ["GET", "/admin/feature-flags/x"],
    ["GET", "/admin/feature-flagsx"],
    // B174-06 (IR-113 lesson): only the exact lower-case path, GET only.
    // Aliases the router may still map to the route fail closed (401).
    ["HEAD", "/admin/feature-flags"],
    ["OPTIONS", "/admin/feature-flags"],
    ["get", "/admin/feature-flags"],
    ["GET", "/admin/Feature-Flags"],
    ["GET", "/ADMIN/feature-flags"],
    ["GET", "/admin/feature-flags//"],
    ["GET", "/admin//feature-flags"],
    ["GET", "/admin/feature%2Dflags"],
    ["GET", "/admin/feature-flags%2F"],
    ["GET", "/admin/feature-flags/../orders"],
    ["GET", "/admin/./feature-flags"],
    ["GET", "/admin/x/../feature-flags"],
    ["GET", "/admin/feature-flags;x"],
    ["GET", "/admin/feature-flags%00"],
    ["GET", "/admin/feature-flags/orders"],
    ["GET", "/x/admin/feature-flags"],
    ["GET", "/admin/feature-flag"],
  ])("refuses %s %s without credentials (401)", async (m, u) => {
    const { res, next } = await run(m, u)
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(401)
  })

  it.each(["/admin/feature-flags/", "/admin/feature-flags?x=1"])(
    "passes the exact path with a trailing slash or query string: %s",
    async (u) => {
      const { res, next } = await run("GET", u)
      expect(next).toHaveBeenCalledWith()
      expect(res.status).not.toHaveBeenCalled()
    }
  )

  it("with credentials the live-user check still runs: a removed user gets 403", async () => {
    const listUsers = jest.fn().mockResolvedValue([])
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() }
    const next = jest.fn()
    const req: any = {
      method: "GET",
      originalUrl: "/admin/feature-flags",
      path: "/admin/feature-flags",
      auth_context: { actor_type: "user", actor_id: "user_gone" },
      scope: { resolve: () => ({ listUsers }) },
    }
    await liveAdminUser(req, res, next)
    expect(listUsers).toHaveBeenCalledWith({ id: "user_gone" }, { take: 1 })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
  })
})
