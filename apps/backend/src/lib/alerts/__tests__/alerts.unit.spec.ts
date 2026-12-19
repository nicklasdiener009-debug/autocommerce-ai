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

describe("B167-01 runbook rules", () => {
  it("count rules fire once with a runbook link and stay quiet at zero", () => {
    for (const [sig, id, file] of [
      ["open_disputes", "dispute_opened", "dispute.md"],
      ["open_shipment_after_cancel", "shipment_after_cancel", "shipment-after-cancel.md"],
      ["open_oversell", "oversell", "oversell.md"],
    ] as const) {
      expect(rules({ [sig]: 0 } as Signals, id)).toEqual([])
      const [c] = rules({ [sig]: 2 } as Signals, id)
      expect(c.details.open).toBe(2)
      expect(c.summary).toContain(`docs/operations/incidents/${file}`)
    }
  })
  it("oss_threshold warns at 80 % and escalates at 100 %", () => {
    expect(rules({}, "oss_threshold")).toEqual([])
    expect(rules({ oss_threshold_bp: 7999 }, "oss_threshold")).toEqual([])
    expect(rules({ oss_threshold_bp: 8000 }, "oss_threshold")[0].severity).toBe("SEV3")
    expect(rules({ oss_threshold_bp: 10000 }, "oss_threshold")[0].severity).toBe("SEV2")
  })
  it("backup_stale fires on age over 26 h or a failure marker, not when unknown", () => {
    expect(rules({}, "backup_stale")).toEqual([])
    expect(rules({ backup_age_hours: 26 }, "backup_stale")).toEqual([])
    expect(rules({ backup_age_hours: 27 }, "backup_stale")).toHaveLength(1)
    expect(rules({ backup_failed_marker: true }, "backup_stale")).toHaveLength(1)
  })
})
