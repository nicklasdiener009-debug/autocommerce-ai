import type {
  Authorization,
  AuthorizeRequest,
} from "../../../lib/ops/governance-port"
import type { NoticeRow } from "../../../modules/order-ops/service"
import type { OrderOpsDeps, PreparedNotice } from "../deps"
import {
  NOTICE_MAX_ATTEMPTS,
  noticeKey,
  recoverExpiredNotices,
  sendDueNotices,
  sendNotice,
} from "../notices"

const last = <T>(a: T[]): T => a[a.length - 1]

/** Notice sending with fakes: governance first, one send per attempt, crash recovery from Medusa's record. */

const NOW = new Date("2026-12-11T12:00:00Z")

function notice(over: Partial<NoticeRow> = {}): NoticeRow {
  return {
    id: "ordntc_1",
    order_id: "order_1",
    store_id: "sc_a",
    kind: "shipped",
    subject_ref: "order_1",
    dedupe_key: "order_1:shipped",
    status: "pending",
    attempts: 0,
    next_attempt_at: null,
    lease_until: null,
    governance_key: null,
    approval_request_id: null,
    effect_mode: null,
    last_reason: null,
    sent_at: null,
    ...over,
  }
}

function setup() {
  const rows = new Map<string, NoticeRow>([["ordntc_1", notice()]])
  const finishes: any[] = []
  const sends: any[] = []
  const auths: AuthorizeRequest[] = []
  const confirms: any[] = []
  const logs: any[] = []
  let decision: Authorization = { decision: "allow", policy_version: "v" }
  let prepared: PreparedNotice | Error = {
    kind: "ready",
    to: "buyer@example.test",
    template: "fulfilment-shipped",
    market: "nl",
    data: { locale: "nl-NL", display_id: 1, parcels: [] },
  }
  let sendError: Error | null = null
  let lookup: "success" | "failure" | "pending" | null = null
  const store = {
    claimNotice: jest.fn(async ({ notice_id }: { notice_id: string }) => {
      const n = rows.get(notice_id)
      if (!n || n.status !== "pending") return null
      n.status = "sending"
      n.attempts++
      n.governance_key = `notice:${n.id}:attempt:${n.attempts}`
      return { ...n }
    }),
    finishNotice: jest.fn(async (i: any) => {
      finishes.push(i)
      const n = rows.get(i.notice_id)!
      if (n.status !== "sending" || n.attempts !== i.attempt) return null
      n.status = i.status
      return { ...n }
    }),
    listDueNotices: jest.fn(async () =>
      [...rows.values()].filter((n) => n.status === "pending").map((n) => n.id)
    ),
    history: jest.fn(async (order_id: string) => ({
      notices: [...rows.values()].filter((n) => n.order_id === order_id),
    })),
    listExpiredNotices: jest.fn(async () =>
      [...rows.values()].filter((n) => n.status === "sending")
    ),
  }
  const deps = {
    store,
    governance: {
      authorize: jest.fn(async (r: AuthorizeRequest) => {
        auths.push(r)
        return decision
      }),
      confirm: jest.fn(async (ref: unknown, o: unknown) => {
        confirms.push([ref, o])
      }),
      isPaused: async () => false,
    },
    mail: {
      effectMode: () => "simulation" as const,
      prepare: jest.fn(async () => {
        if (prepared instanceof Error) throw prepared
        return prepared
      }),
      send: jest.fn(async (i: unknown) => {
        if (sendError) throw sendError
        sends.push(i)
      }),
      lookup: jest.fn(async () => lookup),
    },
    openException: jest.fn(async () => true),
    log: (...a: unknown[]) => logs.push(a),
    now: () => NOW,
    config: { notice_lease_ms: 1000 },
  } as unknown as OrderOpsDeps
  return {
    deps,
    rows,
    finishes,
    sends,
    auths,
    confirms,
    logs,
    set: {
      decision: (d: Authorization) => (decision = d),
      prepared: (p: PreparedNotice | Error) => (prepared = p),
      sendError: (e: Error | null) => (sendError = e),
      lookup: (l: typeof lookup) => (lookup = l),
    },
  }
}

describe("sendNotice", () => {
  it("authorizes customer_message.send, sends once with a per-attempt key and confirms", async () => {
    const t = setup()
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("sent")
    expect(t.auths[0]).toMatchObject({
      action: "customer_message.send",
      effect_mode: "simulation",
      store_id: "sc_a",
      market: "nl",
      data_observed_at: NOW.toISOString(),
      resource: { type: "order_notice", id: "ordntc_1" },
      idempotency_key: "notice:ordntc_1:attempt:1",
    })
    expect(JSON.stringify(t.auths[0].params)).not.toContain("@")
    expect(t.sends).toEqual([
      expect.objectContaining({
        to: "buyer@example.test",
        template: "fulfilment-shipped",
        idempotency_key: "fulfilment-shipped:ordntc_1:1",
      }),
    ])
    expect(t.confirms).toEqual([
      [
        { idempotency_key: "notice:ordntc_1:attempt:1" },
        { status: "succeeded" },
      ],
    ])
    expect(t.rows.get("ordntc_1")!.status).toBe("sent")
    // A second call finds nothing to claim: never two sends.
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("busy")
    expect(t.sends).toHaveLength(1)
    expect(JSON.stringify(t.logs)).not.toContain("buyer@")
  })

  it("acts only on allow: deny and require_approval send nothing", async () => {
    const t = setup()
    t.set.decision({
      decision: "deny",
      policy_version: "v",
      reasons: ["Level 0"],
    })
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("denied")
    expect(last(t.finishes)).toMatchObject({
      status: "denied",
      reason: "level_0",
      effect_mode: "simulation",
    })
    expect(t.deps.openException).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "governance_denied",
        subject_type: "store",
        subject_id: "sc_a",
        dedupe_key: "governance_denied:sc_a:customer_message.send",
        reason_code: "customer_notices_denied",
      })
    )
    expect(t.logs.map((l) => l[1])).toContain("notice.parked")
    t.rows.set("ordntc_1", notice())
    t.set.decision({
      decision: "require_approval",
      policy_version: "v",
      reasons: [],
      approval_request_id: "apr_1",
    })
    expect(
      await sendNotice(t.deps, "ordntc_1", { approval_id: "appr_9" })
    ).toBe("awaiting_approval")
    expect(last(t.auths)!.approval_id).toBe("appr_9")
    expect(last(t.finishes)).toMatchObject({
      status: "awaiting_approval",
      approval_request_id: "apr_1",
    })
    expect(t.sends).toHaveLength(0)
  })

  it("retries while governance is unavailable (fail closed) and alerts once it keeps failing", async () => {
    const t = setup()
    t.deps.governance.authorize = async () => {
      throw new Error("down")
    }
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("retry")
    expect(last(t.finishes)).toMatchObject({
      status: "pending",
      reason: "governance_unavailable",
      next_attempt_at: new Date(NOW.getTime() + 60_000),
    })
    expect(t.deps.openException).not.toHaveBeenCalled()
    t.rows.set("ordntc_1", notice({ attempts: NOTICE_MAX_ATTEMPTS - 1 }))
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("failed")
    expect(t.deps.openException).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "governance_denied",
        reason_code: "governance_unavailable",
        subject_type: "order_notice",
        subject_id: "ordntc_1",
        dedupe_key: "governance_denied:ordntc_1:governance_unavailable",
        retry_eligible: true,
      })
    )
    // An alert that cannot be opened is logged, never thrown.
    t.rows.set("ordntc_1", notice({ attempts: NOTICE_MAX_ATTEMPTS - 1 }))
    ;(t.deps.openException as jest.Mock).mockResolvedValueOnce(false)
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("failed")
    expect(last(t.logs)[1]).toBe("exception.open_failed")
    expect(t.sends).toHaveLength(0)
  })

  it("skips without a valid recipient and retries a failed preparation", async () => {
    const t = setup()
    t.set.prepared({ kind: "skip", reason: "invalid_recipient" })
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("skipped")
    t.rows.set("ordntc_1", notice())
    t.set.prepared(new Error("query down"))
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("retry")
    expect(last(t.finishes)).toMatchObject({
      status: "pending",
      reason: "prepare_failed",
    })
    expect(t.auths).toHaveLength(0)
  })

  it("retries transport failures with backoff, stops at the limit and on permanent codes", async () => {
    const t = setup()
    t.set.sendError(new Error("ac-mail:ECONNREFUSED"))
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("retry")
    expect(last(t.finishes)).toMatchObject({
      status: "pending",
      reason: "econnrefused",
      next_attempt_at: new Date(NOW.getTime() + 60_000),
    })
    expect(last(t.confirms)[1]).toEqual({ status: "failed" })
    t.rows.set("ordntc_1", notice({ attempts: NOTICE_MAX_ATTEMPTS - 1 }))
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("failed")
    t.rows.set("ordntc_1", notice())
    t.set.sendError(new Error("ac-mail:smtp_5xx"))
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("failed")
    t.rows.set("ordntc_1", notice())
    t.set.sendError(new Error("no code"))
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("retry")
    expect(last(t.finishes).reason).toBe("send_failed")
  })

  it("settles an ambiguous send error from Medusa's record before any retry", async () => {
    const t = setup()
    t.set.sendError(new Error("ac-mail:ETIMEDOUT"))
    t.set.lookup("success")
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("sent")
    expect(t.deps.mail.lookup).toHaveBeenCalledWith(
      "fulfilment-shipped:ordntc_1:1"
    )
    expect(last(t.finishes)).toMatchObject({
      status: "sent",
      reason: "sent_after_error",
    })
    expect(last(t.confirms)[1]).toEqual({ status: "succeeded" })
    expect(t.rows.get("ordntc_1")!.status).toBe("sent")

    t.rows.set("ordntc_1", notice())
    t.set.lookup("pending")
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("uncertain")
    expect(last(t.finishes)).toMatchObject({
      status: "uncertain",
      reason: "send_outcome_unknown",
    })
    expect(last(t.confirms)[1]).toEqual({ status: "uncertain" })
    // An uncertain notice is never picked up for another attempt.
    expect(await t.deps.store.listDueNotices({ limit: 10 })).toEqual([])

    t.rows.set("ordntc_1", notice())
    t.deps.mail.lookup = jest.fn(async () => {
      throw new Error("db down")
    })
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("uncertain")

    // A permanent rejection is a definite failure: no lookup needed.
    t.rows.set("ordntc_1", notice())
    t.set.sendError(new Error("ac-mail:smtp_5xx"))
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("failed")
    expect(t.deps.mail.lookup).toHaveBeenCalledTimes(1)
  })

  it("never sends a notice that later events made untrue", async () => {
    const t = setup()
    t.rows.set("ordntc_1", notice({ kind: "partially_shipped" }))
    t.rows.set("ordntc_2", notice({ id: "ordntc_2", kind: "shipped" }))
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("skipped")
    expect(last(t.finishes)).toMatchObject({
      status: "skipped",
      reason: "superseded",
    })
    expect(t.auths).toHaveLength(0)
    expect(t.sends).toHaveLength(0)
    // A store failure while checking is a retryable preparation failure.
    t.rows.set("ordntc_3", notice({ id: "ordntc_3", order_id: "order_3" }))
    ;(t.deps.store.history as jest.Mock).mockRejectedValueOnce(new Error("x"))
    expect(await sendNotice(t.deps, "ordntc_3")).toBe("retry")
  })

  it("treats not_confirmed as uncertain without a lookup, and denies log when the alert cannot open", async () => {
    const t = setup()
    t.set.sendError(new Error("ac-mail:not_confirmed"))
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("uncertain")
    expect(t.deps.mail.lookup).not.toHaveBeenCalled()
    t.set.sendError(null)
    t.rows.set("ordntc_1", notice())
    t.set.decision({ decision: "deny", policy_version: "v", reasons: [] })
    ;(t.deps.openException as jest.Mock).mockResolvedValueOnce(false)
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("denied")
    expect(last(t.logs)[1]).toBe("exception.open_failed")
  })

  it("uses the admin as the governance actor of an admin-requested attempt", async () => {
    const t = setup()
    await sendNotice(t.deps, "ordntc_1", {
      actor: { type: "admin", id: "user_1" },
    })
    expect(last(t.auths)!.actor).toEqual({ type: "admin", id: "user_1" })
    t.rows.set("ordntc_1", notice())
    await sendNotice(t.deps, "ordntc_1")
    expect(last(t.auths)!.actor).toEqual({
      type: "system",
      id: "order_ops_notices",
    })
  })

  it("reports busy when the store fails, and logs a lost lease", async () => {
    const t = setup()
    t.deps.store.claimNotice = (async () => {
      throw new Error("db")
    }) as any
    expect(await sendNotice(t.deps, "ordntc_1")).toBe("busy")
    const u = setup()
    u.deps.store.finishNotice = (async () => null) as any
    expect(await sendNotice(u.deps, "ordntc_1")).toBe("sent")
    expect(u.logs.some((l) => l[1] === "notice.lease_lost")).toBe(true)
    const v = setup()
    v.deps.store.finishNotice = (async () => {
      throw new Error("db")
    }) as any
    expect(await sendNotice(v.deps, "ordntc_1")).toBe("busy")
    expect(v.logs.some((l) => l[1] === "notice.store_unavailable")).toBe(true)
  })
})

describe("sendDueNotices", () => {
  it("sends every due notice and survives a failing list", async () => {
    const t = setup()
    t.rows.set(
      "ordntc_2",
      notice({
        id: "ordntc_2",
        kind: "delivered",
        dedupe_key: "order_1:delivered",
      })
    )
    expect(await sendDueNotices(t.deps, { limit: 10 })).toBe(2)
    t.deps.store.listDueNotices = (async () => {
      throw new Error("db")
    }) as any
    expect(await sendDueNotices(t.deps, { limit: 10 })).toBe(0)
  })
})

describe("recoverExpiredNotices", () => {
  const crashed = (over: Partial<NoticeRow> = {}) =>
    notice({
      status: "sending",
      attempts: 1,
      governance_key: "notice:ordntc_1:attempt:1",
      ...over,
    })

  it("marks sent when Medusa's record says success, never sending again", async () => {
    const t = setup()
    t.rows.set("ordntc_1", crashed())
    t.set.lookup("success")
    expect(await recoverExpiredNotices(t.deps, { limit: 5 })).toBe(1)
    expect(t.deps.mail.lookup).toHaveBeenCalledWith(
      "fulfilment-shipped:ordntc_1:1"
    )
    expect(t.finishes[0]).toMatchObject({ status: "sent", expired: true })
    expect(t.confirms[0][1]).toEqual({ status: "succeeded" })
    expect(t.sends).toHaveLength(0)
  })

  it("retries when nothing reached the provider or it failed, fails when attempts ran out", async () => {
    const t = setup()
    t.rows.set("ordntc_1", crashed())
    t.set.lookup(null)
    await recoverExpiredNotices(t.deps, { limit: 5 })
    expect(last(t.finishes)).toMatchObject({
      status: "pending",
      reason: "sender_crashed_before_send",
    })
    t.rows.set(
      "ordntc_1",
      crashed({ attempts: NOTICE_MAX_ATTEMPTS, governance_key: null })
    )
    t.set.lookup("failure")
    await recoverExpiredNotices(t.deps, { limit: 5 })
    expect(last(t.finishes)).toMatchObject({
      status: "failed",
      reason: "send_failed",
    })
    expect(last(t.confirms)[0]).toEqual({
      idempotency_key: `notice:ordntc_1:attempt:${NOTICE_MAX_ATTEMPTS}`,
    })
  })

  it("marks uncertain when the record is still pending (crash mid-send)", async () => {
    const t = setup()
    t.rows.set("ordntc_1", crashed())
    t.set.lookup("pending")
    expect(await recoverExpiredNotices(t.deps, { limit: 5 })).toBe(1)
    expect(last(t.finishes)).toMatchObject({
      status: "uncertain",
      reason: "send_outcome_unknown",
    })
    expect(last(t.confirms)[1]).toEqual({ status: "uncertain" })
  })

  it("never throws: a failing lookup or list is logged and skipped", async () => {
    const t = setup()
    t.rows.set("ordntc_1", crashed())
    t.deps.mail.lookup = async () => {
      throw new Error("x")
    }
    expect(await recoverExpiredNotices(t.deps, { limit: 5 })).toBe(0)
    expect(t.logs.some((l) => l[1] === "notice.recover_failed")).toBe(true)
    t.deps.store.listExpiredNotices = (async () => {
      throw new Error("db")
    }) as any
    expect(await recoverExpiredNotices(t.deps, { limit: 5 })).toBe(0)
    t.deps.store.listExpiredNotices = (async () => [crashed()]) as any
    t.deps.mail.lookup = async () => "success"
    t.deps.store.finishNotice = (async () => null) as any
    expect(await recoverExpiredNotices(t.deps, { limit: 5 })).toBe(0)
  })

  it("keys Medusa's record by template, notice and attempt", () => {
    expect(noticeKey({ id: "n", kind: "partially_shipped", attempts: 3 })).toBe(
      "fulfilment-partially-shipped:n:3"
    )
  })
})
