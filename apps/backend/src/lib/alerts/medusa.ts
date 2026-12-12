import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { formatLog } from "../log"
import { GOVERNANCE_MODULE } from "../../modules/governance"
import { OPS_EXCEPTION_MODULE } from "../../modules/ops-exception"
import { STORE_LAUNCH_MODULE } from "../../modules/store-launch"
import { SUPPORT_MODULE } from "../../modules/support"
import { OPS_ALERT } from "../../modules/notifications/templates"
import { OwnerEmailSink, WebhookSink, type OwnerMailer } from "./sinks"
import {
  runAlerts,
  type AlertState,
  type AlertStateStore,
  type RunResult,
} from "./engine"
import type { Alert, AlertSink, Signals } from "./types"

/**
 * Medusa wiring (AG-015-21). State and the active-alert list live in Medusa's
 * cache module: shared across processes only when a Redis cache is configured
 * (the default cache is in memory). Losing it is safe: the next pass re-fires
 * what still fails, and the banner refills within one job interval.
 */
export const STATE_KEY = "ac:alerts:state"
export const ACTIVE_KEY = "ac:alerts:active"
export const JOBFAIL_KEY = "ac:alerts:jobfail"
export const READYFAIL_KEY = "ac:alerts:readyfail"
const TTL = 7 * 24 * 3600
export const JOB_WINDOW_MS = 60 * 60 * 1000

type Cache = {
  get<T>(key: string): Promise<T | null>
  set(key: string, data: unknown, ttl?: number): Promise<void>
}
const cacheOf = (c: MedusaContainer) => c.resolve<Cache>(Modules.CACHE)

export class CacheAlertStateStore implements AlertStateStore {
  constructor(private cache: Cache) {}
  async load(): Promise<AlertState> {
    return (await this.cache.get<AlertState>(STATE_KEY)) ?? {}
  }
  async save(s: AlertState) {
    await this.cache.set(STATE_KEY, s, TTL)
  }
}

export class CacheBannerSink implements AlertSink {
  readonly id = "banner"
  constructor(private cache: Cache) {}
  async deliver(a: Alert) {
    const id = `${a.rule}:${a.key}`
    const cur = (await this.cache.get<Alert[]>(ACTIVE_KEY)) ?? []
    const rest = cur.filter((x) => `${x.rule}:${x.key}` !== id)
    await this.cache.set(
      ACTIVE_KEY,
      a.kind === "recovered" ? rest : [a, ...rest],
      TTL
    )
  }
}

export async function activeAlerts(c: MedusaContainer): Promise<Alert[]> {
  return (await cacheOf(c).get<Alert[]>(ACTIVE_KEY)) ?? []
}

/** Call from a job's catch block. Never throws. */
export async function recordJobFailure(c: MedusaContainer, job: string) {
  try {
    const cache = cacheOf(c)
    const all = (await cache.get<Record<string, number[]>>(JOBFAIL_KEY)) ?? {}
    const now = Date.now()
    all[job] = [...(all[job] ?? []), now].filter((t) => now - t < JOB_WINDOW_MS)
    await cache.set(JOBFAIL_KEY, all, TTL)
  } catch {
    /* alerting must never break the job */
  }
}

const CASE_OPEN = ["new", "open", "escalated", "waiting_internal"] as const

export async function collectSignals(c: MedusaContainer): Promise<Signals> {
  const cache = cacheOf(c)
  const now = Date.now()
  const s: Signals = {}

  // Readiness: a database round trip. A fully dead process cannot report
  // itself; the external probe (observability.md section 3) covers that.
  const prevFails = (await cache.get<number>(READYFAIL_KEY)) ?? 0
  try {
    await c.resolve(ContainerRegistrationKeys.PG_CONNECTION).raw("select 1")
    s.ready_consecutive_failures = 0
  } catch {
    s.ready_consecutive_failures = prevFails + 1
  }
  await cache.set(READYFAIL_KEY, s.ready_consecutive_failures, TTL)

  const jf = (await cache.get<Record<string, number[]>>(JOBFAIL_KEY)) ?? {}
  s.job_failures = Object.fromEntries(
    Object.entries(jf).map(([k, v]) => [
      k,
      v.filter((t) => now - t < JOB_WINDOW_MS).length,
    ])
  )

  const exc = c.resolve<any>(OPS_EXCEPTION_MODULE)
  const stores: { id: string }[] = await c
    .resolve<any>(STORE_LAUNCH_MODULE)
    .listStores()
  const support = c.resolve<any>(SUPPORT_MODULE)
  let payment = 0
  let refund = 0
  let recon = 0
  let supportOpen = 0
  let oldest = 0
  for (const st of stores) {
    const count = async (kind: string) =>
      (await exc.list({ store_id: st.id, status: "open", kind, limit: 1 }))
        .count as number
    payment += await count("payment_uncertain")
    refund += await count("refund_failed")
    recon += await count("reconciliation_discrepancy")
    for (const status of CASE_OPEN) {
      const r = await support.listCases(st.id, { status }, { limit: 1 })
      supportOpen += r.count
      if (r.count > 0) {
        const last = await support.listCases(
          st.id,
          { status },
          { limit: 1, offset: r.count - 1 }
        )
        const at = last.cases[0]?.created_at
        if (at)
          oldest = Math.max(oldest, (now - new Date(at).getTime()) / 60000)
      }
    }
  }
  s.open_payment_exceptions = payment
  s.open_refund_exceptions = refund
  s.reconciliation_discrepancies = recon
  s.support_open = supportOpen
  s.support_oldest_minutes = Math.floor(oldest)

  const { current } = await c
    .resolve<any>(GOVERNANCE_MODULE)
    .listPauses({ active_only: true })
  s.active_pauses = current.map((p: any) =>
    p.target ? `${p.scope}:${p.target}` : String(p.scope)
  )
  return s
}

export function containerMailer(c: MedusaContainer): OwnerMailer {
  const notifications = c.resolve(Modules.NOTIFICATION)
  return async ({ to, template, data, idempotency_key }) => {
    const created = (await notifications.createNotifications({
      to,
      channel: "email",
      template,
      data,
      idempotency_key,
    })) as unknown as { status?: string }
    if (created?.status !== "success") throw new Error("ac-mail:not_confirmed")
  }
}

export function containerSinks(
  c: MedusaContainer,
  env: Record<string, string | undefined> = process.env
): AlertSink[] {
  const sinks: AlertSink[] = [new CacheBannerSink(cacheOf(c))]
  if (env.OWNER_ALERT_EMAIL)
    sinks.push(
      new OwnerEmailSink({
        to: env.OWNER_ALERT_EMAIL,
        send: containerMailer(c),
      })
    )
  const hook = new WebhookSink({
    enabled: env.ALERT_WEBHOOK_ENABLED === "true",
    url: env.ALERT_WEBHOOK_URL,
  })
  if (hook.enabled) sinks.push(hook)
  return sinks
}

export async function runAlertPass(
  c: MedusaContainer,
  opts: { env?: Record<string, string | undefined>; now?: () => number } = {}
): Promise<RunResult> {
  const logger = c.resolve(ContainerRegistrationKeys.LOGGER)
  const signals = await collectSignals(c)
  const r = await runAlerts({
    signals,
    sinks: containerSinks(c, opts.env),
    store: new CacheAlertStateStore(cacheOf(c)),
    now: opts.now,
    onSinkError: (sink, e) =>
      logger.warn(
        formatLog("alerts", "sink.failed", {
          sink,
          code: (e as Error)?.message?.slice(0, 40) ?? "unknown",
        })
      ),
  })
  if (r.fired.length || r.recovered.length)
    logger.info(
      formatLog("alerts", "pass", {
        fired: r.fired.length,
        recovered: r.recovered.length,
      })
    )
  return r
}
