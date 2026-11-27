import {
  attemptDispatch,
  backoffSeconds,
  enqueueAndAttempt,
  MAX_ATTEMPTS,
  reasonFromError,
  runDueDispatches,
  type DispatchDeps,
  type Prepared,
} from "../dispatch"
import type { DispatchRow } from "../service"

/** In-memory stand-in for the dispatch table, same claim rules as the SQL. */
class FakeStore {
  rows = new Map<
    string,
    DispatchRow & {
      next: number | null
      lockedUntil: number | null
      last_error: string | null
      external_id: string | null
    }
  >()
  seq = 0
  constructor(public clock: { t: number }) {}

  async ensureDispatch(template: string, subjectId: string) {
    for (const r of this.rows.values()) {
      if (r.template === template && r.subject_id === subjectId) {
        return { id: r.id, created: false }
      }
    }
    const id = `ndsp_${++this.seq}`
    this.rows.set(id, {
      id,
      template,
      subject_id: subjectId,
      status: "pending",
      attempts: 0,
      next: this.clock.t,
      lockedUntil: null,
      last_error: null,
      external_id: null,
    })
    return { id, created: true }
  }
  private due(r: any) {
    return (
      ((r.status === "pending" || r.status === "retry") &&
        (r.next === null || r.next <= this.clock.t)) ||
      (r.status === "sending" && r.lockedUntil < this.clock.t)
    )
  }
  async claim(id: string, lease: number) {
    const r = this.rows.get(id)
    if (!r || !this.due(r)) {
      return null
    }
    r.status = "sending"
    r.attempts += 1
    r.lockedUntil = this.clock.t + lease * 1000
    return { ...r }
  }
  async listDueIds(limit: number) {
    return [...this.rows.values()]
      .filter((r) => this.due(r))
      .slice(0, limit)
      .map((r) => r.id)
  }
  private held(id: string, attempt: number) {
    const r = this.rows.get(id)!
    return r.status === "sending" && r.attempts === attempt
  }
  async markSent(id: string, attempt: number, ext: string | null) {
    if (!this.held(id, attempt)) {
      return false
    }
    Object.assign(this.rows.get(id)!, {
      status: "sent",
      external_id: ext,
      next: null,
      lockedUntil: null,
    })
    return true
  }
  async markRetry(id: string, attempt: number, reason: string, at: Date) {
    if (!this.held(id, attempt)) {
      return false
    }
    Object.assign(this.rows.get(id)!, {
      status: "retry",
      last_error: reason,
      next: at.getTime(),
      lockedUntil: null,
    })
    return true
  }
  async markFinal(
    id: string,
    attempt: number,
    status: "failed" | "skipped",
    reason: string
  ) {
    if (!this.held(id, attempt)) {
      return false
    }
    Object.assign(this.rows.get(id)!, {
      status,
      last_error: reason,
      next: null,
      lockedUntil: null,
    })
    return true
  }
}

function setup(
  opts: { prepared?: () => Prepared; send?: () => Promise<any> } = {}
) {
  const clock = { t: 1_000_000 }
  const store = new FakeStore(clock)
  const logs: string[] = []
  const sends: any[] = []
  const deps: DispatchDeps = {
    store,
    prepare: async () =>
      opts.prepared
        ? opts.prepared()
        : { kind: "ready", to: "guest@example.com", data: { display_id: 1 } },
    send: async (input) => {
      sends.push(input)
      if (opts.send) {
        return opts.send()
      }
      return { external_id: "<m1@test>" }
    },
    logger: {
      info: (m) => logs.push(m),
      warn: (m) => logs.push(m),
      error: (m) => logs.push(m),
    },
    now: () => clock.t,
  }
  return { clock, store, logs, sends, deps }
}

describe("notification dispatch", () => {
  it("sends once and records the provider id", async () => {
    const s = setup()
    expect(
      await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    ).toBe("sent")
    const row = [...s.store.rows.values()][0]
    expect(row.status).toBe("sent")
    expect(row.external_id).toBe("<m1@test>")
    expect(s.sends).toHaveLength(1)
    expect(s.sends[0].idempotency_key).toBe("order-confirmation:order_1:1")
  })

  it("a duplicate event sends nothing (same subject and template)", async () => {
    const s = setup()
    await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    expect(
      await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    ).toBe("duplicate")
    expect(await runDueDispatches(s.deps)).toMatchObject({ sent: 0 })
    expect(s.sends).toHaveLength(1)
    expect(s.store.rows.size).toBe(1)
  })

  it("concurrent claims: only one sender wins", async () => {
    const s = setup()
    const { id } = await s.store.ensureDispatch("order-confirmation", "order_1")
    const results = await Promise.all([
      attemptDispatch(s.deps, id),
      attemptDispatch(s.deps, id),
      attemptDispatch(s.deps, id),
    ])
    expect(results.filter((r) => r === "sent")).toHaveLength(1)
    expect(results.filter((r) => r === "busy")).toHaveLength(2)
    expect(s.sends).toHaveLength(1)
  })

  it("a failed send is retried with backoff (delayed delivery) and then sent", async () => {
    let fail = 2
    const s = setup({
      send: async () => {
        if (fail-- > 0) {
          throw new Error("ac-mail:ECONNREFUSED")
        }
        return { external_id: "<ok@test>" }
      },
    })
    expect(
      await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    ).toBe("retry")
    // not due yet: nothing happens
    expect(await runDueDispatches(s.deps)).toMatchObject({ retry: 0, sent: 0 })
    s.clock.t += backoffSeconds(1) * 1000
    expect(await runDueDispatches(s.deps)).toMatchObject({ retry: 1 })
    s.clock.t += backoffSeconds(2) * 1000
    expect(await runDueDispatches(s.deps)).toMatchObject({ sent: 1 })
    const row = [...s.store.rows.values()][0]
    expect(row.status).toBe("sent")
    expect(row.attempts).toBe(3)
    expect(
      s.logs.some(
        (l) =>
          l.includes("notification.retry_scheduled") &&
          l.includes("reason=ECONNREFUSED")
      )
    ).toBe(true)
  })

  it("gives up after MAX_ATTEMPTS and logs notification.failed", async () => {
    const s = setup({
      send: async () => {
        throw new Error("ac-mail:ETIMEDOUT")
      },
    })
    await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      s.clock.t += backoffSeconds(i) * 1000
      await runDueDispatches(s.deps)
    }
    const row = [...s.store.rows.values()][0]
    expect(row.status).toBe("failed")
    expect(row.attempts).toBe(MAX_ATTEMPTS)
    expect(s.sends).toHaveLength(MAX_ATTEMPTS)
    expect(s.logs.some((l) => l.includes("notification.failed"))).toBe(true)
  })

  it("a permanent SMTP rejection is not retried", async () => {
    const s = setup({
      send: async () => {
        throw new Error("ac-mail:smtp_5xx")
      },
    })
    expect(
      await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    ).toBe("failed")
    expect(s.sends).toHaveLength(1)
  })

  it("an order that is not paid yet is not sent, and is skipped after the last attempt", async () => {
    const s = setup({
      prepared: () => ({ kind: "not_ready", reason: "not_paid" }),
    })
    expect(
      await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    ).toBe("retry")
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      s.clock.t += backoffSeconds(i) * 1000
      await runDueDispatches(s.deps)
    }
    expect([...s.store.rows.values()][0].status).toBe("skipped")
    expect(s.sends).toHaveLength(0)
  })

  it("a crashed sender's lease expires and the job retries", async () => {
    const s = setup()
    const { id } = await s.store.ensureDispatch("order-confirmation", "order_1")
    await s.store.claim(id, 120) // sender crashed after claiming
    expect(await runDueDispatches(s.deps)).toMatchObject({ sent: 0 })
    s.clock.t += 121_000
    expect(await runDueDispatches(s.deps)).toMatchObject({ sent: 1 })
  })

  it("never throws when the store or provider fails", async () => {
    const s = setup()
    s.deps.store.ensureDispatch = async () => {
      throw new Error("db down")
    }
    await expect(
      enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    ).resolves.toBe("busy")
    const t = setup({
      send: async () => {
        throw new Error("boom guest@example.com")
      },
    })
    await expect(
      enqueueAndAttempt(t.deps, "order-confirmation", "order_1")
    ).resolves.toBe("retry")
  })

  it("logs identifiers and codes only, never addresses or provider messages", async () => {
    const s = setup({
      send: async () => {
        throw new Error("550 guest@example.com rejected")
      },
    })
    await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    expect(reasonFromError(new Error("550 guest@example.com rejected"))).toBe(
      "send_failed"
    )
    expect(s.logs.join("\n")).not.toContain("guest@example.com")
    expect(s.logs.join("\n")).not.toContain("550")
  })
  it("each attempt uses its own Medusa idempotency key (AG7-01)", async () => {
    let fail = 1
    const s = setup({
      send: async () => {
        if (fail-- > 0) {
          throw new Error("ac-mail:ETIMEDOUT")
        }
        return { external_id: "<ok@test>" }
      },
    })
    await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    s.clock.t += backoffSeconds(1) * 1000
    await runDueDispatches(s.deps)
    expect(s.sends.map((x) => x.idempotency_key)).toEqual([
      "order-confirmation:order_1:1",
      "order-confirmation:order_1:2",
    ])
  })

  it("a crash mid-send is retried after the lease and the row is only marked sent after the provider returns (AG7-01)", async () => {
    const s = setup()
    const { id } = await s.store.ensureDispatch("order-confirmation", "order_1")
    // Sender A claims, then the process dies inside the provider call.
    await s.store.claim(id, 120)
    expect([...s.store.rows.values()][0].status).toBe("sending")
    s.clock.t += 121_000
    expect(await runDueDispatches(s.deps)).toMatchObject({ sent: 1 })
    expect(s.sends[0].idempotency_key).toBe("order-confirmation:order_1:2")
  })

  it("a stale sender whose lease was taken over cannot overwrite the outcome", async () => {
    let release!: () => void
    const slow = new Promise<void>((r) => (release = r))
    let calls = 0
    const s = setup({
      send: async () => {
        calls += 1
        if (calls === 1) {
          await slow // sender A hangs past its lease
          throw new Error("ac-mail:ETIMEDOUT")
        }
        return { external_id: "<b@test>" }
      },
    })
    const { id } = await s.store.ensureDispatch("order-confirmation", "order_1")
    const a = attemptDispatch(s.deps, id)
    await new Promise((r) => setImmediate(r))
    s.clock.t += 121_000
    expect(await attemptDispatch(s.deps, id)).toBe("sent") // sender B
    release()
    expect(await a).toBe("busy")
    const row = [...s.store.rows.values()][0]
    expect(row.status).toBe("sent")
    expect(row.external_id).toBe("<b@test>")
    expect(s.logs.some((l) => l.includes("notification.lease_lost"))).toBe(true)
  })
})
