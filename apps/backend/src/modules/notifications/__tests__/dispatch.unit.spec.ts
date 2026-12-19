import {
  attemptDispatch,
  backoffSeconds,
  enqueueAndAttempt,
  MAX_ATTEMPTS,
  PAUSE_DEFER_SECONDS,
  PAUSE_MAX_AGE_SECONDS,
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
      created_at: new Date(this.clock.t),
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
  async markDeferred(id: string, attempt: number, reason: string, at: Date) {
    if (!this.held(id, attempt)) {
      return false
    }
    const r = this.rows.get(id)!
    Object.assign(r, {
      status: "retry",
      attempts: r.attempts - 1,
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
  opts: {
    prepared?: () => Prepared
    send?: () => Promise<any>
    isPaused?: DispatchDeps["isPaused"]
    onPauseExpired?: DispatchDeps["onPauseExpired"]
    isHardBounced?: DispatchDeps["isHardBounced"]
    onHardBounced?: DispatchDeps["onHardBounced"]
    onFailed?: DispatchDeps["onFailed"]
  } = {}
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
    isPaused: opts.isPaused,
    onPauseExpired: opts.onPauseExpired,
    isHardBounced: opts.isHardBounced,
    onHardBounced: opts.onHardBounced,
    onFailed: opts.onFailed,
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

/**
 * R-032 (PROMPT-004 AG-004-02): store and provider failure paths. Each case
 * pins what happens to the row and what the caller sees; none may throw.
 */
describe("notification dispatch failure paths", () => {
  const T = "order-confirmation"
  const rowOf = (s: ReturnType<typeof setup>) => [...s.store.rows.values()][0]

  it("a claim that throws (store down) is busy and logged, nothing sent", async () => {
    const s = setup()
    s.store.claim = async () => {
      throw new Error("db down")
    }
    expect(await enqueueAndAttempt(s.deps, T, "order_1")).toBe("busy")
    expect(s.sends).toHaveLength(0)
    expect(s.logs.join("\n")).toContain("notification.store_unavailable")
  })

  it("a row that is not due (already sent) is busy and never re-sent", async () => {
    const s = setup()
    await enqueueAndAttempt(s.deps, T, "order_1")
    expect(await attemptDispatch(s.deps, rowOf(s).id)).toBe("busy")
    expect(s.sends).toHaveLength(1)
  })

  it("a prepare step that throws is retried with backoff, not failed", async () => {
    const s = setup()
    s.deps.prepare = async () => {
      throw new Error("query down")
    }
    expect(await enqueueAndAttempt(s.deps, T, "order_1")).toBe("retry")
    expect(rowOf(s)).toMatchObject({
      status: "retry",
      last_error: "prepare_failed",
      next: s.clock.t + backoffSeconds(1) * 1000,
    })
    expect(s.sends).toHaveLength(0)
  })

  it("a skip (e.g. invalid recipient) is final, logged, and never sent", async () => {
    const s = setup({
      prepared: () => ({ kind: "skip", reason: "invalid_recipient" }),
    })
    expect(await enqueueAndAttempt(s.deps, T, "order_1")).toBe("skipped")
    expect(rowOf(s)).toMatchObject({
      status: "skipped",
      last_error: "invalid_recipient",
    })
    expect(s.sends).toHaveLength(0)
    expect(s.logs.join("\n")).toContain("notification.skipped")
    // A skipped row is never due again.
    expect(await s.store.listDueIds(10)).toEqual([])
  })

  it("an unknown template is a permanent failure after one attempt", async () => {
    const s = setup({
      send: async () => {
        throw new Error("ac-mail:unknown_template")
      },
    })
    expect(await enqueueAndAttempt(s.deps, T, "order_1")).toBe("failed")
    expect(rowOf(s)).toMatchObject({ status: "failed", attempts: 1 })
  })

  it.each([
    ["skip", () => ({ kind: "skip", reason: "order_not_found" }) as Prepared],
    [
      "not_ready",
      () => ({ kind: "not_ready", reason: "not_paid" }) as Prepared,
    ],
    [
      "send failure",
      () => ({ kind: "ready", to: "g@example.com", data: {} }) as Prepared,
    ],
  ])(
    "lease lost while recording a %s outcome: busy, outcome not written",
    async (_label, prepared) => {
      const s = setup({
        prepared,
        send: async () => {
          throw new Error("ac-mail:ETIMEDOUT")
        },
      })
      s.store.markFinal = async () => false
      s.store.markRetry = async () => false
      expect(await enqueueAndAttempt(s.deps, T, "order_1")).toBe("busy")
      expect(rowOf(s).status).toBe("sending")
      expect(s.logs.join("\n")).toContain("notification.lease_lost")
    }
  )

  it("not_ready on the last attempt: lease lost leaves the row to its holder", async () => {
    const s = setup({
      prepared: () => ({ kind: "not_ready", reason: "not_paid" }),
    })
    const { id } = await s.store.ensureDispatch(T, "order_1")
    rowOf(s).attempts = MAX_ATTEMPTS - 1
    s.store.markFinal = async () => false
    expect(await attemptDispatch(s.deps, id)).toBe("busy")
  })

  it("permanent failure with the lease lost is busy, not failed", async () => {
    const s = setup({
      send: async () => {
        throw new Error("ac-mail:smtp_5xx")
      },
    })
    s.store.markFinal = async () => false
    expect(await enqueueAndAttempt(s.deps, T, "order_1")).toBe("busy")
    expect(s.logs.join("\n")).not.toContain("notification.failed")
  })

  it("sent but the lease was lost before markSent: busy, not reported sent", async () => {
    const s = setup()
    s.store.markSent = async () => false
    expect(await enqueueAndAttempt(s.deps, T, "order_1")).toBe("busy")
    expect(s.sends).toHaveLength(1)
    expect(s.logs.join("\n")).not.toContain("notification.sent")
  })

  it("markSent failing after a successful send is retried: at least once, a second copy is possible (order-notifications.md section 4)", async () => {
    const s = setup()
    const real = s.store.markSent.bind(s.store)
    s.store.markSent = async () => {
      throw new Error("db down")
    }
    expect(await enqueueAndAttempt(s.deps, T, "order_1")).toBe("retry")
    expect(rowOf(s).status).toBe("retry")
    s.store.markSent = real
    s.clock.t += backoffSeconds(1) * 1000
    expect(await runDueDispatches(s.deps)).toMatchObject({ sent: 1 })
    expect(s.sends).toHaveLength(2)
  })

  it("the store failing while recording any outcome is busy; the lease then lets the job retry", async () => {
    const s = setup({
      send: async () => {
        throw new Error("ac-mail:ETIMEDOUT")
      },
    })
    s.store.markRetry = async () => {
      throw new Error("db down")
    }
    expect(await enqueueAndAttempt(s.deps, T, "order_1")).toBe("busy")
    expect(s.logs.join("\n")).toContain("notification.store_unavailable")
    expect(rowOf(s).status).toBe("sending")
    expect(await runDueDispatches(s.deps)).toMatchObject({ busy: 0, sent: 0 })
    s.clock.t += 121_000
    expect(await s.store.listDueIds(10)).toEqual([rowOf(s).id])
  })

  it("the retry job returns zero counts when listing due rows fails", async () => {
    const s = setup()
    s.store.listDueIds = async () => {
      throw new Error("db down")
    }
    expect(await runDueDispatches(s.deps)).toEqual({
      sent: 0,
      retry: 0,
      failed: 0,
      skipped: 0,
      busy: 0,
      paused: 0,
    })
    expect(s.logs.join("\n")).toContain("notification.store_unavailable")
  })

  it("backoff clamps below 1 and above the table", () => {
    expect(backoffSeconds(0)).toBe(backoffSeconds(1))
    expect(backoffSeconds(99)).toBe(7200)
  })

  it("reads only well-formed ac-mail codes", () => {
    expect(reasonFromError(new Error("x ac-mail:smtp_5xx y"))).toBe("smtp_5xx")
    expect(reasonFromError("not an error")).toBe("send_failed")
    expect(reasonFromError(undefined)).toBe("send_failed")
  })
})

describe("governance pause (AG-015-09)", () => {
  const customer = (): Prepared => ({
    kind: "ready",
    to: "guest@example.com",
    data: { display_id: 1 },
    pause: { action: "customer_message.send", sales_channel_id: "sc_1" },
  })

  it("a paused customer message is not sent, keeps its attempt and is retried after the pause", async () => {
    let paused = true
    const seen: unknown[] = []
    const s = setup({
      prepared: customer,
      isPaused: async (subject) => {
        seen.push(subject)
        return paused
      },
    })
    expect(
      await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    ).toBe("paused")
    const row = [...s.store.rows.values()][0]
    expect(s.sends).toHaveLength(0)
    expect(row).toMatchObject({
      status: "retry",
      attempts: 0,
      last_error: "paused",
    })
    expect(row.next).toBe(s.clock.t + PAUSE_DEFER_SECONDS * 1000)
    expect(seen[0]).toEqual({
      action: "customer_message.send",
      sales_channel_id: "sc_1",
    })
    // A long pause never uses up the retry budget.
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) {
      s.clock.t += PAUSE_DEFER_SECONDS * 1000
      expect(await runDueDispatches(s.deps)).toMatchObject({ paused: 1 })
    }
    expect(row.attempts).toBe(0)
    paused = false
    s.clock.t += PAUSE_DEFER_SECONDS * 1000
    expect(await runDueDispatches(s.deps)).toMatchObject({ sent: 1, paused: 0 })
    expect(s.sends).toHaveLength(1)
    expect(s.sends[0].idempotency_key).toBe("order-confirmation:order_1:1")
  })

  it("fails closed: no pause check, a throwing check or a non-boolean answer counts as paused", async () => {
    for (const isPaused of [
      undefined,
      async () => {
        throw new Error("db down")
      },
      async () => undefined as unknown as boolean,
    ]) {
      const s = setup({ prepared: customer, isPaused })
      expect(
        await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
      ).toBe("paused")
      expect(s.sends).toHaveLength(0)
    }
  })

  it("an operator alert without a pause subject is not checked", async () => {
    const isPaused = jest.fn(async () => true)
    const s = setup({ isPaused })
    expect(
      await enqueueAndAttempt(s.deps, "ops-payment-unreconciled", "payses_1")
    ).toBe("sent")
    expect(isPaused).not.toHaveBeenCalled()
  })

  it("a lost lease while deferring reports busy", async () => {
    const s = setup({ prepared: customer, isPaused: async () => true })
    s.store.markDeferred = async () => false
    expect(
      await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    ).toBe("busy")
    expect(s.sends).toHaveLength(0)
  })
})

describe("paused message age limit (IR-W2-55 L2)", () => {
  const customer = (): Prepared => ({
    kind: "ready",
    to: "guest@example.com",
    data: { display_id: 1 },
    pause: { action: "customer_message.send", sales_channel_id: "sc_1" },
  })
  async function aged(opts: {
    onPauseExpired?: DispatchDeps["onPauseExpired"]
  }) {
    const s = setup({ prepared: customer, isPaused: async () => true, ...opts })
    expect(
      await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    ).toBe("paused")
    const row = [...s.store.rows.values()][0]
    s.clock.t += PAUSE_MAX_AGE_SECONDS * 1000
    return { s, row }
  }

  it("is dropped with an exception once held past the limit, never sent late", async () => {
    const expired = jest.fn(async () => undefined)
    const { s, row } = await aged({ onPauseExpired: expired })
    expect(await runDueDispatches(s.deps)).toMatchObject({ skipped: 1 })
    expect(row).toMatchObject({
      status: "skipped",
      last_error: "paused_expired",
    })
    expect(expired).toHaveBeenCalledWith(
      expect.objectContaining({ id: row.id, template: "order-confirmation" }),
      { action: "customer_message.send", sales_channel_id: "sc_1" }
    )
    expect(s.sends).toHaveLength(0)
    expect(s.logs.join("\n")).toContain("notification.paused_expired")
  })

  it("keeps waiting when the exception cannot be opened, or nobody opens it", async () => {
    const failing = await aged({
      onPauseExpired: async () => {
        throw new Error("exceptions down")
      },
    })
    expect(await runDueDispatches(failing.s.deps)).toMatchObject({ paused: 1 })
    expect(failing.row.status).toBe("retry")
    expect(failing.s.logs.join("\n")).toContain(
      "notification.paused_expiry_failed"
    )
    const none = await aged({})
    expect(await runDueDispatches(none.s.deps)).toMatchObject({ paused: 1 })
    expect(none.row.status).toBe("retry")
  })

  it("younger than the limit it is deferred, and a lost lease while dropping reports busy", async () => {
    const expired = jest.fn(async () => undefined)
    const s = setup({
      prepared: customer,
      isPaused: async () => true,
      onPauseExpired: expired,
    })
    await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    s.clock.t += PAUSE_MAX_AGE_SECONDS * 1000 - 1000
    expect(await runDueDispatches(s.deps)).toMatchObject({ paused: 1 })
    expect(expired).not.toHaveBeenCalled()
    s.clock.t += PAUSE_DEFER_SECONDS * 1000
    s.store.markFinal = async () => false
    expect(await runDueDispatches(s.deps)).toMatchObject({ busy: 1 })
  })
})

describe("reasonFromError with non-Error values", () => {
  it.each([undefined, null, "boom", 42, {}, { message: undefined }])(
    "gives the generic code for %p",
    (e) => {
      expect(reasonFromError(e)).toBe("send_failed")
    }
  )
  it("reads the code from a plain object message", () => {
    expect(reasonFromError({ message: "x ac-mail:smtp_4xx" })).toBe("smtp_4xx")
  })
})

describe("hard bounce gate (B115-01)", () => {
  const customer = (): Prepared => ({
    kind: "ready",
    to: "guest@example.com",
    data: { display_id: 1 },
    pause: { action: "customer_message.send", sales_channel_id: "sc_1" },
  })
  const run = (
    isHardBounced: DispatchDeps["isHardBounced"],
    prepared = customer,
    onHardBounced: DispatchDeps["onHardBounced"] = async () => {}
  ) => {
    const s = setup({
      prepared,
      isPaused: async () => false,
      isHardBounced,
      onHardBounced,
    })
    return enqueueAndAttempt(s.deps, "order-confirmation", "order_1").then(
      (r) => ({ r, s })
    )
  }

  it("a hard-bounced recipient gets no customer mail", async () => {
    const seen: unknown[] = []
    const { r, s } = await run(async (to, subject) => {
      seen.push([to, subject])
      return true
    })
    expect(r).toBe("skipped")
    expect(s.sends).toHaveLength(0)
    expect([...s.store.rows.values()][0]).toMatchObject({
      status: "skipped",
      last_error: "hard_bounced",
    })
    expect(seen[0]).toEqual([
      "guest@example.com",
      { action: "customer_message.send", sales_channel_id: "sc_1" },
    ])
  })
  it("opens an exception for the skipped mail (IR-W2-102 M1)", async () => {
    const opened: unknown[] = []
    const { r } = await run(
      async () => true,
      customer,
      async (row, subject) => {
        opened.push([row.template, row.subject_id, subject.action])
      }
    )
    expect(r).toBe("skipped")
    expect(opened).toEqual([
      ["order-confirmation", "order_1", "customer_message.send"],
    ])
  })
  it("if the exception cannot be opened the row is retried, never dropped silently", async () => {
    for (const hook of [
      async () => {
        throw new Error("port down")
      },
      undefined,
    ]) {
      const s = setup({
        prepared: customer,
        isPaused: async () => false,
        isHardBounced: async () => true,
        onHardBounced: hook,
      })
      expect(
        await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
      ).toBe("retry")
      expect([...s.store.rows.values()][0]).toMatchObject({
        status: "retry",
        last_error: "hard_bounce_exception_failed",
      })
      expect(s.sends).toHaveLength(0)
    }
  })
  it("a suppressed but not hard-bounced recipient still gets order mail", async () => {
    const { r, s } = await run(async () => false)
    expect(r).toBe("sent")
    expect(s.sends).toHaveLength(1)
  })
  it("a failing check never loses the mail", async () => {
    const { r, s } = await run(async () => {
      throw new Error("db down")
    })
    expect(r).toBe("sent")
    expect(s.logs.join("\n")).toContain("bounce_check_failed")
  })
  it("a lost lease while skipping changes nothing", async () => {
    const s = setup({
      prepared: customer,
      isPaused: async () => false,
      isHardBounced: async () => true,
      onHardBounced: async () => {},
    })
    s.store.markFinal = async () => false
    expect(
      await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    ).toBe("busy")
  })
  it("operator mail without a pause subject is never checked", async () => {
    let called = false
    const { r } = await run(
      async () => ((called = true), true),
      () => ({ kind: "ready", to: "ops@example.com", data: {} })
    )
    expect(r).toBe("sent")
    expect(called).toBe(false)
  })
})

describe("failed mail raises an owner exception (B127-06)", () => {
  const boom = async () => {
    throw new Error("ac-mail:ETIMEDOUT")
  }
  async function exhaust(s: ReturnType<typeof setup>) {
    await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      s.clock.t += backoffSeconds(i) * 1000
      await runDueDispatches(s.deps)
    }
  }
  it("is called exactly once after the last retry, not on earlier attempts", async () => {
    const calls: any[] = []
    const s = setup({
      send: boom,
      onFailed: async (row, reason) => {
        calls.push({ id: row.id, reason, status: row.status })
      },
    })
    await enqueueAndAttempt(s.deps, "order-confirmation", "order_1")
    expect(calls).toHaveLength(0)
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      s.clock.t += backoffSeconds(i) * 1000
      await runDueDispatches(s.deps)
    }
    expect(calls).toHaveLength(1)
    expect(calls[0].reason).toBe("ETIMEDOUT")
    expect(s.sends).toHaveLength(MAX_ATTEMPTS)
    // a later job run never re-sends nor re-reports
    s.clock.t += 10_000_000
    await runDueDispatches(s.deps)
    expect(calls).toHaveLength(1)
    expect(s.sends).toHaveLength(MAX_ATTEMPTS)
  })
  it("a permanent rejection reports at once", async () => {
    let n = 0
    const s = setup({
      send: async () => {
        throw new Error("ac-mail:smtp_5xx")
      },
      onFailed: async () => {
        n++
      },
    })
    expect(await enqueueAndAttempt(s.deps, "order-confirmation", "o2")).toBe(
      "failed"
    )
    expect(n).toBe(1)
  })
  it("a throwing onFailed never breaks the dispatch outcome", async () => {
    const s = setup({
      send: boom,
      onFailed: async () => {
        throw new Error("port down")
      },
    })
    await exhaust(s)
    expect([...s.store.rows.values()][0].status).toBe("failed")
    expect(s.logs.some((l) => l.includes("failed_exception_error"))).toBe(true)
  })
  it("a sent mail or a skip never reports", async () => {
    let n = 0
    const s = setup({
      onFailed: async () => {
        n++
      },
    })
    await enqueueAndAttempt(s.deps, "order-confirmation", "o3")
    expect(n).toBe(0)
  })
})
