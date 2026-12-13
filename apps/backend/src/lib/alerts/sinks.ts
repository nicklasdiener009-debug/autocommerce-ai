import { alertKey } from "./engine"
import type { Alert, AlertSink } from "./types"

/** Banner sink: the admin control centre reads active() (newest first). */
export class BannerSink implements AlertSink {
  readonly id = "banner"
  private active_ = new Map<string, Alert>()
  async deliver(a: Alert) {
    const id = `${a.rule}:${a.key}`
    if (a.kind === "recovered") this.active_.delete(id)
    else this.active_.set(id, a)
  }
  active(): Alert[] {
    return [...this.active_.values()].sort((x, y) => (x.at < y.at ? 1 : -1))
  }
}

/**
 * Owner e-mail through the existing notification sender (test mode: the mock
 * outbox). The mailer port is the same send() shape as DispatchDeps.send.
 */
export type OwnerMailer = (input: {
  to: string
  template: string
  data: Record<string, unknown>
  idempotency_key: string
}) => Promise<unknown>

export const OWNER_ALERT_TEMPLATE = "ops-alert"

export class OwnerEmailSink implements AlertSink {
  readonly id = "owner_email"
  constructor(
    private opts: {
      to: string
      send: OwnerMailer
      minSeverity?: "SEV1" | "SEV2" | "SEV3"
    }
  ) {}
  async deliver(a: Alert) {
    const rank = { SEV1: 1, SEV2: 2, SEV3: 3 }
    // SEV3 is a daily summary topic, not an e-mail each (observability.md).
    if (rank[a.severity] > rank[this.opts.minSeverity ?? "SEV2"]) return
    await this.opts.send({
      to: this.opts.to,
      template: OWNER_ALERT_TEMPLATE,
      data: {
        kind: a.kind,
        rule: a.rule,
        severity: a.severity,
        summary: a.summary,
        details: a.details,
      },
      idempotency_key: alertKey(a),
    })
  }
}

/** Optional outbound webhook. Disabled unless enabled AND a URL is set. */
export class WebhookSink implements AlertSink {
  readonly id = "webhook"
  constructor(
    private opts: {
      enabled?: boolean
      url?: string
      fetch?: (
        url: string,
        init: { method: string; headers: Record<string, string>; body: string }
      ) => Promise<{ ok: boolean; status: number }>
    }
  ) {}
  get enabled() {
    return this.opts.enabled === true && /^https:\/\//.test(this.opts.url ?? "")
  }
  async deliver(a: Alert) {
    if (!this.enabled) return
    const f = this.opts.fetch ?? (globalThis.fetch as any)
    const res = await f(this.opts.url!, {
      method: "POST",
      // Stable per delivery (B140-05b G8), so a receiver can drop a retry.
      headers: {
        "content-type": "application/json",
        "idempotency-key": alertKey(a),
      },
      body: JSON.stringify({
        kind: a.kind,
        rule: a.rule,
        severity: a.severity,
        summary: a.summary,
        details: a.details,
        at: a.at,
      }),
    })
    if (!res.ok) throw new Error(`webhook_${res.status}`)
  }
}

export function buildSinks(
  env: Record<string, string | undefined>,
  send: OwnerMailer,
  banner: BannerSink
): AlertSink[] {
  const sinks: AlertSink[] = [banner]
  if (env.OWNER_ALERT_EMAIL)
    sinks.push(new OwnerEmailSink({ to: env.OWNER_ALERT_EMAIL, send }))
  const hook = new WebhookSink({
    enabled: env.ALERT_WEBHOOK_ENABLED === "true",
    url: env.ALERT_WEBHOOK_URL,
  })
  if (hook.enabled) sinks.push(hook)
  return sinks
}
