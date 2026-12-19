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
  ])("refuses %s %s without credentials (401)", async (m, u) => {
    const { res, next } = await run(m, u)
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(401)
  })
})
