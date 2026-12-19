import {
  BannerSink,
  MemoryAlertStateStore,
  OwnerEmailSink,
  REPEAT_MS,
  WebhookSink,
  buildSinks,
  runAlerts,
  type Alert,
  type AlertSink,
  type Signals,
} from ".."
import { DEFAULT_RULES } from "../rules"

const ev = (s: Signals) => DEFAULT_RULES.flatMap((r) => r.evaluate(s))
const rules = (s: Signals, id: string) => ev(s).filter((c) => c.rule === id)

describe("rules", () => {
  it("backend_down needs two consecutive failures", () => {
    expect(rules({ ready_consecutive_failures: 1 }, "backend_down")).toEqual([])
    const [c] = rules({ ready_consecutive_failures: 2 }, "backend_down")
    expect(c.severity).toBe("SEV1")
  })
  it("job_failures fires per job at 3+", () => {
    const r = rules({ job_failures: { b: 3, a: 5, c: 2 } }, "job_failures")
    expect(r.map((x) => x.key)).toEqual(["a", "b"])
  })
  it("payment/refund exceptions fire separately", () => {
    const r = rules(
      { open_payment_exceptions: 1, open_refund_exceptions: 2 },
      "payment_refund_exceptions"
    )
    expect(r.map((x) => x.key)).toEqual(["payment", "refund"])
    expect(rules({}, "payment_refund_exceptions")).toEqual([])
  })
  it("reconciliation mismatch", () => {
    expect(
      rules({ reconciliation_discrepancies: 0 }, "reconciliation_mismatch")
    ).toEqual([])
    expect(
      rules({ reconciliation_discrepancies: 2 }, "reconciliation_mismatch")
    ).toHaveLength(1)
  })
  it("support backlog by count or age", () => {
    expect(
      rules({ support_open: 5, support_oldest_minutes: 60 }, "support_backlog")
    ).toEqual([])
    expect(rules({ support_open: 20 }, "support_backlog")).toHaveLength(1)
    expect(
      rules(
        { support_open: 1, support_oldest_minutes: 1500 },
        "support_backlog"
      )
    ).toHaveLength(1)
    expect(
      rules(
        { support_open: 0, support_oldest_minutes: 9999 },
        "support_backlog"
      )
    ).toEqual([])
  })
  it("governance pause per distinct scope", () => {
    const r = rules(
      { active_pauses: ["ads", "ads", "price"] },
      "governance_pause"
    )
    expect(r.map((x) => x.key)).toEqual(["ads", "price"])
  })
})

class Rec implements AlertSink {
  id = "rec"
  got: Alert[] = []
  async deliver(a: Alert) {
    this.got.push(a)
  }
}

describe("engine", () => {
  const down: Signals = { ready_consecutive_failures: 3 }
  it("dedupes, repeats after 6h, recovers once", async () => {
    const store = new MemoryAlertStateStore()
    const sink = new Rec()
    let t = 1_000_000
    const run = (signals: Signals) =>
      runAlerts({ signals, sinks: [sink], store, now: () => t })
    expect((await run(down)).fired).toHaveLength(1)
    t += 60_000
    const r2 = await run(down)
    expect(r2.fired).toHaveLength(0)
    expect(r2.suppressed).toBe(1)
    t += REPEAT_MS
    expect((await run(down)).fired).toHaveLength(1)
    const r4 = await run({})
    expect(r4.recovered).toHaveLength(1)
    expect((await run({})).recovered).toHaveLength(0)
    expect(sink.got.map((a) => a.kind)).toEqual([
      "firing",
      "firing",
      "recovered",
    ])
  })
  it("a failing sink does not block others; all failing retries next pass", async () => {
    const store = new MemoryAlertStateStore()
    const bad: AlertSink = {
      id: "bad",
      deliver: async () => {
        throw new Error("x")
      },
    }
    const good = new Rec()
    const errs: string[] = []
    await runAlerts({
      signals: down,
      sinks: [bad, good],
      store,
      onSinkError: (id) => errs.push(id),
    })
    expect(good.got).toHaveLength(1)
    expect(errs).toEqual(["bad"])
    const store2 = new MemoryAlertStateStore()
    await runAlerts({ signals: down, sinks: [bad], store: store2 })
    const again = new Rec()
    expect(
      (await runAlerts({ signals: down, sinks: [again], store: store2 })).fired
    ).toHaveLength(1)
  })
  // B140-05 gap G1: the banner always succeeds, so a failed owner e-mail
  // used to be lost until the 6 h repeat. It is retried to that sink only,
  // with the same alert (same `at`, so the same mail idempotency key).
  it("retries only the failed sink on the next pass, same alert, until delivered", async () => {
    const store = new MemoryAlertStateStore()
    const banner = new Rec()
    let fail = 2
    const mails: Alert[] = []
    const email: AlertSink = {
      id: "owner_email",
      deliver: async (a) => {
        if (fail-- > 0) throw new Error("ac-mail:not_confirmed")
        mails.push(a)
      },
    }
    let t = 5_000_000
    const run = () =>
      runAlerts({ signals: down, sinks: [banner, email], store, now: () => t })
    const r1 = await run()
    expect(r1.fired).toHaveLength(1)
    const at = r1.fired[0].at
    t += 60_000
    await run() // second e-mail failure
    t += 60_000
    const r3 = await run()
    expect(mails).toHaveLength(1)
    expect(mails[0].at).toBe(at)
    expect(r3.retried).toHaveLength(1)
    expect(banner.got).toHaveLength(1) // the banner is not re-delivered
    t += 60_000
    await run()
    expect(mails).toHaveLength(1) // delivered: no further sends
    expect((await store.load())["backend_down:ready"]?.pending).toBeUndefined()
  })
  it("a pending retry is dropped once the condition recovers", async () => {
    const store = new MemoryAlertStateStore()
    const banner = new Rec()
    const mails: Alert[] = []
    let fail = true
    const email: AlertSink = {
      id: "owner_email",
      deliver: async (a) => {
        if (fail) throw new Error("x")
        mails.push(a)
      },
    }
    await runAlerts({ signals: down, sinks: [banner, email], store })
    fail = false
    const r = await runAlerts({ signals: {}, sinks: [banner, email], store })
    expect(r.recovered).toHaveLength(1)
    expect(mails.map((a) => a.kind)).toEqual(["recovered"])
    expect(await store.load()).toEqual({})
  })
})

// B140-05b G6: the alert pass runs in one transaction. A crash after a mail
// was sent but before the state committed used to re-fire with a new `at`,
// so a new mail key and a duplicate owner mail. The alert time is now
// recorded as an intent outside the transaction before delivery and reused.
describe("engine intents (B140-05b G6)", () => {
  const down: Signals = { ready_consecutive_failures: 3 }
  class IntentStore extends MemoryAlertStateStore {
    saved: Record<string, string> = {}
    async save(st: Parameters<MemoryAlertStateStore["save"]>[0]) {
      await super.save(st)
      this.saved = {} // same transaction as the state (contract)
    }
    intents = {
      load: async () => ({ ...this.saved }),
      save: async (id: string, at: string) => {
        this.saved[id] = at
      },
    }
  }
  it("a pass that crashed before commit re-delivers with the same alert time", async () => {
    const store = new IntentStore()
    const got: Alert[] = []
    const sink: AlertSink = {
      id: "owner_email",
      deliver: async (a) => void got.push(a),
    }
    let t = 9_000_000
    const crashing = {
      ...store,
      load: () => store.load(),
      intents: store.intents,
      save: async () => {
        throw new Error("crash before commit")
      },
    }
    await expect(
      runAlerts({ signals: down, sinks: [sink], store: crashing, now: () => t })
    ).rejects.toThrow("crash")
    t += 60_000
    await runAlerts({ signals: down, sinks: [sink], store, now: () => t })
    expect(got).toHaveLength(2)
    expect(got[1].at).toBe(got[0].at) // same at -> same mail key -> no second mail
  })
  it("a committed pass clears the intent so a later re-fire gets a new time", async () => {
    const store = new IntentStore()
    const got: Alert[] = []
    const sink: AlertSink = {
      id: "owner_email",
      deliver: async (a) => void got.push(a),
    }
    let t = 9_000_000
    const run = (s: Signals) =>
      runAlerts({ signals: s, sinks: [sink], store, now: () => t })
    await run(down)
    t += 60_000
    await run({}) // recovered
    t += 60_000
    await run(down) // flaps back: a new firing, new time
    expect(got.map((a) => a.kind)).toEqual(["firing", "recovered", "firing"])
    expect(got[2].at).not.toBe(got[0].at)
    expect((await store.load()).__intents__).toBeUndefined()
  })
})

describe("sinks", () => {
  const alert = (severity: "SEV1" | "SEV3"): Alert => ({
    rule: "backend_down",
    key: "ready",
    severity,
    summary: "s",
    details: { n: 1 },
    kind: "firing",
    at: "2026-12-12T00:00:00.000Z",
  })
  it("banner shows firing and clears on recovery", async () => {
    const b = new BannerSink()
    await b.deliver(alert("SEV1"))
    expect(b.active()).toHaveLength(1)
    await b.deliver({ ...alert("SEV1"), kind: "recovered" })
    expect(b.active()).toHaveLength(0)
  })
  it("owner email sends SEV1/2 through the sender, skips SEV3", async () => {
    const sent: any[] = []
    const s = new OwnerEmailSink({
      to: "owner@example.test",
      send: async (i) => sent.push(i),
    })
    await s.deliver(alert("SEV1"))
    await s.deliver(alert("SEV3"))
    expect(sent).toHaveLength(1)
    expect(sent[0].idempotency_key).toContain("backend_down:ready:firing")
  })
  it("webhook is disabled by default and needs https", async () => {
    const calls: any[] = []
    const fetch = async (u: string, i: any) => (
      calls.push([u, i]),
      { ok: true, status: 200 }
    )
    await new WebhookSink({ url: "https://h.test/x", fetch }).deliver(
      alert("SEV1")
    )
    await new WebhookSink({
      enabled: true,
      url: "http://h.test/x",
      fetch,
    }).deliver(alert("SEV1"))
    expect(calls).toHaveLength(0)
    await new WebhookSink({
      enabled: true,
      url: "https://h.test/x",
      fetch,
    }).deliver(alert("SEV1"))
    expect(calls).toHaveLength(1)
    // B140-05b G8: a stable key per alert, so a receiver can drop a retry.
    const a = alert("SEV1")
    expect(calls[0][1].headers["idempotency-key"]).toBe(
      `alert:${a.rule}:${a.key}:${a.kind}:${a.at}`
    )
    await expect(
      new WebhookSink({
        enabled: true,
        url: "https://h.test/x",
        fetch: async () => ({ ok: false, status: 500 }),
      }).deliver(alert("SEV1"))
    ).rejects.toThrow("webhook_500")
  })
  it("buildSinks: webhook off by default, email only when configured", () => {
    const b = new BannerSink()
    expect(buildSinks({}, async () => {}, b).map((s) => s.id)).toEqual([
      "banner",
    ])
    expect(
      buildSinks(
        {
          OWNER_ALERT_EMAIL: "o@example.test",
          ALERT_WEBHOOK_ENABLED: "true",
          ALERT_WEBHOOK_URL: "https://h.test",
        },
        async () => {},
        b
      ).map((s) => s.id)
    ).toEqual(["banner", "owner_email", "webhook"])
  })
})
