import {
  AUDIT_FIELD_MAX,
  persistAudit,
  adminMutationAudit,
  routePattern,
} from "../audit"

const rec = {
  actor_type: "user",
  actor_id: "user_1",
  method: "POST",
  route: "admin.ac.suppliers.:id.sync",
  ids: "sup_123456",
  store_id: "sc_A",
  status: 200,
}
const scopeOf = (map: Record<string, unknown>) =>
  ({ resolve: (k: string) => map[k] ?? { info: () => undefined } }) as any

describe("persistAudit (B130-01)", () => {
  it("writes one row with only the audit fields", async () => {
    const create = jest.fn().mockResolvedValue({})
    await persistAudit(
      { scope: scopeOf({ admin_audit: { createAdminAudits: create } }) } as any,
      rec
    )
    expect(create).toHaveBeenCalledTimes(1)
    const row = create.mock.calls[0][0]
    expect(Object.keys(row).sort()).toEqual(
      [
        "actor_id",
        "actor_type",
        "method",
        "occurred_at",
        "path_ids",
        "route",
        "status",
        "store_id",
      ].sort()
    )
  })

  it("on write failure opens an owner exception and does not throw", async () => {
    const open = jest.fn().mockResolvedValue({ id: "x", created: true })
    await expect(
      persistAudit(
        {
          scope: scopeOf({
            admin_audit: {
              createAdminAudits: jest
                .fn()
                .mockRejectedValue(new Error("db down")),
            },
            ops_exception: { open },
          }),
        } as any,
        rec
      )
    ).resolves.toBeUndefined()
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupe_key: "admin_audit_write_failed",
        severity: "high",
        approval_required: false,
      })
    )
    expect(JSON.stringify(open.mock.calls[0][0])).not.toContain("db down")
  })

  it("never throws even when the exception port also fails", async () => {
    await expect(
      persistAudit(
        {
          scope: scopeOf({
            admin_audit: {
              createAdminAudits: jest.fn().mockRejectedValue(new Error("x")),
            },
            ops_exception: {
              open: jest.fn().mockRejectedValue(new Error("y")),
            },
          }),
        } as any,
        rec
      )
    ).resolves.toBeUndefined()
  })

  it("the middleware persists on finish and a failing write leaves the response alone", async () => {
    const create = jest.fn().mockRejectedValue(new Error("down"))
    const handlers: Record<string, () => void> = {}
    const req: any = {
      method: "POST",
      originalUrl: "/admin/ac/suppliers/sup_123456/sync",
      scope: scopeOf({ admin_audit: { createAdminAudits: create } }),
      auth_context: { actor_id: "user_1", actor_type: "user" },
      body: { secret: "s3cret" },
    }
    const res: any = {
      statusCode: 200,
      once: (e: string, f: () => void) => (handlers[e] = f),
    }
    const next = jest.fn()
    adminMutationAudit(req, res, next)
    handlers.finish()
    await new Promise((r) => setImmediate(r))
    expect(next).toHaveBeenCalled()
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        route: "admin.ac.suppliers.:id.sync",
        actor_id: "user_1",
      })
    )
    expect(JSON.stringify(create.mock.calls)).not.toContain("s3cret")
  })

  it("caps route and path ids so a made-up long path cannot bloat the insert-only table (IR-210 M2)", async () => {
    const long = "/admin/" + "x".repeat(5000) + "/" + "sup_123456/".repeat(500)
    expect(routePattern(long).length).toBeLessThanOrEqual(AUDIT_FIELD_MAX)
    const create = jest.fn().mockResolvedValue({})
    const handlers: Record<string, () => void> = {}
    adminMutationAudit(
      {
        method: "POST",
        originalUrl: long,
        scope: scopeOf({ admin_audit: { createAdminAudits: create } }),
        auth_context: { actor_id: "user_1", actor_type: "user" },
      } as any,
      {
        statusCode: 404,
        once: (e: string, f: () => void) => (handlers[e] = f),
      } as any,
      jest.fn()
    )
    handlers.finish()
    await new Promise((r) => setImmediate(r))
    const row = create.mock.calls[0][0]
    expect(row.route.length).toBeLessThanOrEqual(AUDIT_FIELD_MAX)
    expect(row.path_ids.length).toBeLessThanOrEqual(AUDIT_FIELD_MAX)
    // persistAudit caps a direct caller too
    const direct = jest.fn().mockResolvedValue({})
    await persistAudit(
      { scope: scopeOf({ admin_audit: { createAdminAudits: direct } }) } as any,
      { ...rec, route: "r".repeat(1000), ids: "i".repeat(1000) }
    )
    expect(direct.mock.calls[0][0].route.length).toBe(AUDIT_FIELD_MAX)
    expect(direct.mock.calls[0][0].path_ids.length).toBe(AUDIT_FIELD_MAX)
  })
})
