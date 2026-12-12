import AcNotificationsModuleService from "../service"

/**
 * R-032 (PROMPT-004 AG-004-02): the dispatch store's own logic without a
 * database. The generated MedusaService CRUD methods are fakes on a bare
 * instance; the SQL methods get a fake manager. What the SQL itself does is
 * covered against Postgres in integration-tests/http/notifications.spec.ts;
 * here we pin duplicate handling, error propagation, parameter order and
 * the lease-holder result.
 */

type Fake = AcNotificationsModuleService & Record<string, any>

function bare(over: Record<string, any> = {}): Fake {
  const svc = Object.create(AcNotificationsModuleService.prototype) as Fake
  Object.assign(svc, over)
  return svc
}

function sql(rows: any[] | undefined) {
  const calls: { sql: string; params: unknown[] }[] = []
  return {
    calls,
    manager: {
      execute: async (s: string, params: unknown[] = []) => {
        calls.push({ sql: s, params })
        return rows as any[]
      },
    },
  }
}

const unique = Object.assign(new Error("duplicate key value"), {
  code: "23505",
})

describe("ensureDispatch", () => {
  it("returns the existing row for a duplicate event", async () => {
    const create = jest.fn()
    const svc = bare({
      listNotificationDispatches: async () => [{ id: "ndsp_1" }],
      createNotificationDispatches: create,
    })
    expect(await svc.ensureDispatch("order-confirmation", "order_1")).toEqual({
      id: "ndsp_1",
      created: false,
    })
    expect(create).not.toHaveBeenCalled()
  })

  it("creates a pending row on first use", async () => {
    const create = jest.fn(async (d: any) => ({ id: "ndsp_2", ...d }))
    const svc = bare({
      listNotificationDispatches: async () => [],
      createNotificationDispatches: create,
    })
    expect(await svc.ensureDispatch("order-confirmation", "order_1")).toEqual({
      id: "ndsp_2",
      created: true,
    })
    expect(create.mock.calls[0][0]).toMatchObject({
      template: "order-confirmation",
      subject_id: "order_1",
      status: "pending",
      attempts: 0,
    })
  })

  it("a concurrent insert of the same event loses the race and reports a duplicate", async () => {
    let n = 0
    const svc = bare({
      listNotificationDispatches: async () =>
        n++ === 0 ? [] : [{ id: "ndsp_w" }],
      createNotificationDispatches: async () => {
        throw unique
      },
    })
    expect(await svc.ensureDispatch("t", "s")).toEqual({
      id: "ndsp_w",
      created: false,
    })
  })

  it("rethrows a unique violation when the winner's row cannot be read", async () => {
    const svc = bare({
      listNotificationDispatches: async () => [],
      createNotificationDispatches: async () => {
        throw new Error("Notification dispatch already exists")
      },
    })
    await expect(svc.ensureDispatch("t", "s")).rejects.toThrow("already exists")
  })

  it("recognises a unique violation by its Postgres code alone", async () => {
    const svc = bare({
      listNotificationDispatches: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: "ndsp_w" }]),
      createNotificationDispatches: async () => {
        throw { code: "23505" }
      },
    })
    expect(await svc.ensureDispatch("t", "s")).toEqual({
      id: "ndsp_w",
      created: false,
    })
  })

  it("rethrows any other database error (the caller logs store_unavailable)", async () => {
    const svc = bare({
      listNotificationDispatches: async () => [],
      createNotificationDispatches: async () => {
        throw new Error("connection refused")
      },
    })
    await expect(svc.ensureDispatch("t", "s")).rejects.toThrow(
      "connection refused"
    )
  })
})

describe("recordPaymentCheck", () => {
  const at = new Date("2026-11-27T12:00:00Z")

  it("counts re-checks on an existing row", async () => {
    const update = jest.fn()
    const svc = bare({
      listPaymentChecks: async () => [{ id: "payses_1", checks: 2 }],
      updatePaymentChecks: update,
    })
    await svc.recordPaymentCheck("payses_1", "open", false, at)
    expect(update).toHaveBeenCalledWith({
      id: "payses_1",
      outcome: "open",
      final: false,
      checked_at: at,
      checks: 3,
    })
  })

  it("treats a missing count as zero", async () => {
    const update = jest.fn()
    const svc = bare({
      listPaymentChecks: async () => [{ id: "payses_1", checks: null }],
      updatePaymentChecks: update,
    })
    await svc.recordPaymentCheck("payses_1", "open", false, at)
    expect(update.mock.calls[0][0].checks).toBe(1)
  })

  it("inserts the first check, and ignores a concurrent insert of the same session", async () => {
    const create = jest.fn()
    const svc = bare({
      listPaymentChecks: async () => [],
      createPaymentChecks: create,
    })
    await svc.recordPaymentCheck("payses_1", "captured", true, at)
    expect(create).toHaveBeenCalledWith({
      id: "payses_1",
      outcome: "captured",
      final: true,
      checked_at: at,
      checks: 1,
    })
    const racing = bare({
      listPaymentChecks: async () => [],
      createPaymentChecks: async () => {
        throw unique
      },
    })
    await expect(
      racing.recordPaymentCheck("payses_1", "open", false, at)
    ).resolves.toBeUndefined()
  })

  it("rethrows other insert errors", async () => {
    const svc = bare({
      listPaymentChecks: async () => [],
      createPaymentChecks: async () => {
        throw new Error("connection refused")
      },
    })
    await expect(
      svc.recordPaymentCheck("payses_1", "open", false, at)
    ).rejects.toThrow("connection refused")
  })
})

describe("claim and listDueIds", () => {
  it("claim returns the claimed row with a numeric attempt count", async () => {
    const db = sql([
      {
        id: "ndsp_1",
        template: "t",
        subject_id: "s",
        status: "sending",
        attempts: "2",
      },
    ])
    expect(
      await bare().claim("ndsp_1", 120, { manager: db.manager } as any)
    ).toEqual({
      id: "ndsp_1",
      template: "t",
      subject_id: "s",
      status: "sending",
      attempts: 2,
    })
    expect(db.calls[0].params).toEqual([120, "ndsp_1"])
    expect(db.calls[0].sql).toMatch(/"locked_until" < now\(\)/)
  })

  it("claim returns created_at as a Date when the row has one", async () => {
    const db = sql([
      {
        id: "ndsp_1",
        template: "t",
        subject_id: "s",
        status: "sending",
        attempts: 1,
        created_at: "2026-12-01T00:00:00.000Z",
      },
    ])
    const row = await bare().claim("ndsp_1", 120, {
      manager: db.manager,
    } as any)
    expect(row?.created_at).toEqual(new Date("2026-12-01T00:00:00.000Z"))
    expect(db.calls[0].sql).toMatch(/"created_at"/)
  })

  it.each([[[]], [undefined]])(
    "claim returns null when another sender holds the row (%p)",
    async (rows) => {
      const db = sql(rows as any)
      expect(
        await bare().claim("ndsp_1", 120, { manager: db.manager } as any)
      ).toBeNull()
    }
  )

  it("listDueIds returns ids, oldest first, limited", async () => {
    const db = sql([{ id: "a" }, { id: "b" }])
    expect(await bare().listDueIds(50, { manager: db.manager } as any)).toEqual(
      ["a", "b"]
    )
    expect(db.calls[0].params).toEqual([50])
    expect(db.calls[0].sql).toMatch(
      /order by "next_attempt_at" asc nulls first/
    )
    const none = sql(undefined)
    expect(
      await bare().listDueIds(50, { manager: none.manager } as any)
    ).toEqual([])
  })
})

describe("lease-conditional outcome writes", () => {
  it("markSent writes only for the current lease holder and attempt", async () => {
    const db = sql([{ id: "ndsp_1" }])
    expect(
      await bare().markSent("ndsp_1", 3, "<m@test>", {
        manager: db.manager,
      } as any)
    ).toBe(true)
    expect(db.calls[0].params).toEqual(["<m@test>", "ndsp_1", 3])
    expect(db.calls[0].sql).toMatch(/"status" = 'sending' and "attempts" = \?/)
  })

  it("markRetry and markFinal pass their values before id and attempt", async () => {
    const at = new Date(0)
    const r = sql([{ id: "ndsp_1" }])
    expect(
      await bare().markRetry("ndsp_1", 1, "ETIMEDOUT", at, {
        manager: r.manager,
      } as any)
    ).toBe(true)
    expect(r.calls[0].params).toEqual(["ETIMEDOUT", at, "ndsp_1", 1])
    const f = sql([{ id: "ndsp_1" }])
    expect(
      await bare().markFinal("ndsp_1", 6, "failed", "smtp_5xx", {
        manager: f.manager,
      } as any)
    ).toBe(true)
    expect(f.calls[0].params).toEqual(["failed", "smtp_5xx", "ndsp_1", 6])
  })

  it("markDeferred gives the attempt back and keeps the lease condition", async () => {
    const at = new Date(0)
    const d = sql([{ id: "ndsp_1" }])
    expect(
      await bare().markDeferred("ndsp_1", 2, "paused", at, {
        manager: d.manager,
      } as any)
    ).toBe(true)
    expect(d.calls[0].params).toEqual(["paused", at, "ndsp_1", 2])
    expect(d.calls[0].sql).toMatch(/"attempts" = "attempts" - 1/)
    // Without a context the decorator takes a fresh manager.
    const e = sql([])
    const svc = bare({ baseRepository_: { getFreshManager: () => e.manager } })
    expect(await svc.markDeferred("ndsp_1", 2, "paused", at)).toBe(false)
    expect(e.calls).toHaveLength(1)
    expect(d.calls[0].sql).toMatch(/"status" = 'sending' and "attempts" = \?/)
  })

  it.each([[[]], [undefined], [[{ id: "a" }, { id: "b" }]]])(
    "reports the lease as lost unless exactly one row changed (%p)",
    async (rows) => {
      const db = sql(rows as any)
      expect(
        await bare().markSent("ndsp_1", 1, null, { manager: db.manager } as any)
      ).toBe(false)
    }
  )
})
