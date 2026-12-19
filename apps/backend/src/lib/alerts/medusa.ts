import { randomUUID } from "node:crypto"
import { existsSync, statSync } from "node:fs"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { formatLog } from "../log"
import { GOVERNANCE_MODULE } from "../../modules/governance"
import { FINANCE_LEDGER_MODULE } from "../../modules/finance-ledger"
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
 * Medusa wiring (AG-015-21, durable since AG-015-23). Alert state, the
 * active-alert list, the readiness counter and job failures live in Postgres
 * (tables ops_alert_kv and ops_job_failure, ops-exception module), so dedupe
 * and the banner survive restarts and work without a Redis cache.
 */
export const STATE_KEY = "state"
export const ACTIVE_KEY = "active"
export const READYFAIL_KEY = "readyfail"
export const JOB_WINDOW_MS = 60 * 60 * 1000
export const JOB_FAILURE_CAP = 100
/** Advisory-lock key of the alert pass (one pass at a time across processes). */
export const ALERT_LOCK_KEY = 15023

/** Narrow persistence port; the Medusa implementation is `pgAlertDb`. */
export interface AlertDb {
  get<T>(key: string): Promise<T | null>
  set(key: string, value: unknown): Promise<void>
  addJobFailure(job: string, at: number): Promise<void>
  /** Failure counts per job since `since` (ms); also prunes older rows. */
  jobFailureCounts(since: number): Promise<Record<string, number>>
}

type Knex = {
  raw(sql: string, bindings?: unknown[]): Promise<{ rows: any[] }>
  transaction?<T>(fn: (trx: Knex) => Promise<T>): Promise<T>
}

export function pgAlertDb(db: Knex): AlertDb {
  return {
    async get<T>(key: string) {
      const r = await db.raw(
        `select value from ops_alert_kv where id = ? and deleted_at is null`,
        [key]
      )
      return r.rows.length ? (r.rows[0].value as T) : null
    },
    async set(key, value) {
      await db.raw(
        `insert into ops_alert_kv (id, value) values (?, ?::jsonb)
         on conflict (id) do update set value = excluded.value, updated_at = now(), deleted_at = null`,
        [key, JSON.stringify(value)]
      )
    },
    async addJobFailure(job, at) {
      // Bounded on write, so rows cannot pile up while ac-alerts is down:
      // only the window and at most JOB_FAILURE_CAP newest rows per job.
      await db.raw(
        `delete from ops_job_failure where job = ? and (at < ? or id not in
           (select id from ops_job_failure where job = ? order by at desc limit ?))`,
        [
          job,
          new Date(at - JOB_WINDOW_MS).toISOString(),
          job,
          JOB_FAILURE_CAP - 1,
        ]
      )
      await db.raw(
        `insert into ops_job_failure (id, job, at) values (?, ?, ?)`,
        [`opsjf_${randomUUID()}`, job, new Date(at).toISOString()]
      )
    },
    async jobFailureCounts(since) {
      const iso = new Date(since).toISOString()
      await db.raw(`delete from ops_job_failure where at < ?`, [iso])
      const r = await db.raw(
        `select job, count(*)::int as n from ops_job_failure where at >= ? group by job`,
        [iso]
      )
      return Object.fromEntries(r.rows.map((x: any) => [x.job, Number(x.n)]))
    },
  }
}

const knexOf = (c: MedusaContainer) =>
  c.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown as Knex
const dbOf = (c: MedusaContainer, k: Knex = knexOf(c)) => pgAlertDb(k)

export class DbAlertStateStore implements AlertStateStore {
  constructor(private db: AlertDb) {}
  async load(): Promise<AlertState> {
    return (await this.db.get<AlertState>(STATE_KEY)) ?? {}
  }
  async save(s: AlertState) {
    await this.db.set(STATE_KEY, s)
  }
}

export class DbBannerSink implements AlertSink {
  readonly id = "banner"
  constructor(private db: AlertDb) {}
  async deliver(a: Alert) {
    const id = `${a.rule}:${a.key}`
    const cur = (await this.db.get<Alert[]>(ACTIVE_KEY)) ?? []
    const rest = cur.filter((x) => `${x.rule}:${x.key}` !== id)
    await this.db.set(ACTIVE_KEY, a.kind === "recovered" ? rest : [a, ...rest])
  }
}

export async function activeAlerts(c: MedusaContainer): Promise<Alert[]> {
  return (await dbOf(c).get<Alert[]>(ACTIVE_KEY)) ?? []
}

/** Call from a job's catch block. Never throws. */
export async function recordJobFailure(c: MedusaContainer, job: string) {
  try {
    await dbOf(c).addJobFailure(job, Date.now())
  } catch {
    /* alerting must never break the job */
  }
}

/** Optional: BACKUP_STATUS_FILE (mtime = last success) and BACKUP_FAILED_FILE (marker). Unset = unknown. */
export function backupSignals(
  env: Record<string, string | undefined> = process.env
): Pick<Signals, "backup_age_hours" | "backup_failed_marker"> {
  const out: Pick<Signals, "backup_age_hours" | "backup_failed_marker"> = {}
  try {
    if (env.BACKUP_STATUS_FILE)
      out.backup_age_hours = Math.floor(
        (Date.now() - statSync(env.BACKUP_STATUS_FILE).mtimeMs) / 3_600_000
      )
  } catch {
    out.backup_age_hours = Number.MAX_SAFE_INTEGER
  }
  if (env.BACKUP_FAILED_FILE) out.backup_failed_marker = existsSync(env.BACKUP_FAILED_FILE)
  return out
}

const DISPUTE_WINDOW_MS = 21 * 24 * 3_600_000

/** Open OSS exception from the daily job (B165-10): risk_review, store "global". */
export async function ossLevel(exc: any): Promise<Signals["oss_level"]> {
  const page = await exc.list({
    store_id: "global",
    status: "open",
    kind: "risk_review",
    limit: 50,
  })
  const codes = (page.exceptions as { reason_code: string }[]).map(
    (e) => e.reason_code
  )
  if (codes.includes("oss_threshold_over")) return "over"
  if (codes.includes("oss_threshold_warn80")) return "warn80"
  return undefined
}

/** Orders with a chargeback ledger entry in the last 21 days and no reversal (won dispute) yet. */
export async function openDisputes(
  c: MedusaContainer,
  storeIds: string[]
): Promise<number> {
  const svc = c.resolve<any>(FINANCE_LEDGER_MODULE)
  const from = new Date(Date.now() - DISPUTE_WINDOW_MS)
  const to = new Date()
  let open = 0
  for (const store_id of storeIds) {
    const list = async (kind: string) =>
      ((await svc.listEntries({ store_id, kind, from, to, limit: 200 })).entries as {
        order_id: string | null
        id: string
      }[]).map((e) => e.order_id ?? `entry:${e.id}`)
    const won = new Set(await list("chargeback_reversal"))
    open += new Set(await list("chargeback")).size
    for (const o of new Set(await list("chargeback"))) if (won.has(o)) open -= 1
  }
  return open
}

const CASE_OPEN = ["new", "open", "escalated", "waiting_internal"] as const

export async function collectSignals(
  c: MedusaContainer,
  db: AlertDb = dbOf(c)
): Promise<Signals> {
  const now = Date.now()
  const s: Signals = {}

  // Readiness: a database round trip. A fully dead process cannot report
  // itself; the external probe (observability.md section 3) covers that.
  const prevFails = (await db.get<number>(READYFAIL_KEY)) ?? 0
  try {
    await c.resolve(ContainerRegistrationKeys.PG_CONNECTION).raw("select 1")
    s.ready_consecutive_failures = 0
  } catch {
    s.ready_consecutive_failures = prevFails + 1
  }
  await db.set(READYFAIL_KEY, s.ready_consecutive_failures)

  s.job_failures = await db.jobFailureCounts(now - JOB_WINDOW_MS)

  const exc = c.resolve<any>(OPS_EXCEPTION_MODULE)
  const stores: { id: string }[] = await c
    .resolve<any>(STORE_LAUNCH_MODULE)
    .listStores()
  const support = c.resolve<any>(SUPPORT_MODULE)
  let payment = 0
  let refund = 0
  let recon = 0
  let oversell = 0
  let afterCancel = 0
  let supportOpen = 0
  let oldest = 0
  for (const st of stores) {
    const count = async (kind: string) =>
      (await exc.list({ store_id: st.id, status: "open", kind, limit: 1 }))
        .count as number
    payment += await count("payment_uncertain")
    refund += await count("refund_failed")
    recon += await count("reconciliation_discrepancy")
    oversell += await count("inventory_shortage")
    afterCancel += await count("cancellation_conflict")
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
  s.open_oversell = oversell
  s.open_shipment_after_cancel = afterCancel
  Object.assign(s, backupSignals())
  s.oss_level = await ossLevel(exc)
  s.open_disputes = await openDisputes(c, stores.map((x) => x.id))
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
  env: Record<string, string | undefined> = process.env,
  db: AlertDb = dbOf(c)
): AlertSink[] {
  const sinks: AlertSink[] = [new DbBannerSink(db)]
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

/**
 * One pass at a time across processes: the whole pass runs in a transaction
 * holding a Postgres advisory lock (pg_try_advisory_xact_lock). A second
 * concurrent pass skips instead of reading stale state and firing twice.
 */
export async function runAlertPass(
  c: MedusaContainer,
  opts: { env?: Record<string, string | undefined>; now?: () => number } = {}
): Promise<RunResult> {
  const knex = knexOf(c)
  if (!knex.transaction) return runLockedPass(c, dbOf(c, knex), opts)
  return knex.transaction(async (trx) => {
    const got = await trx.raw(`select pg_try_advisory_xact_lock(?) as ok`, [
      ALERT_LOCK_KEY,
    ])
    if (!got.rows[0]?.ok) return { fired: [], recovered: [], suppressed: 0 }
    return runLockedPass(c, pgAlertDb(trx), opts)
  })
}

async function runLockedPass(
  c: MedusaContainer,
  db: AlertDb,
  opts: { env?: Record<string, string | undefined>; now?: () => number }
): Promise<RunResult> {
  const logger = c.resolve(ContainerRegistrationKeys.LOGGER)
  const signals = await collectSignals(c, db)
  const r = await runAlerts({
    signals,
    sinks: containerSinks(c, opts.env, db),
    store: new DbAlertStateStore(db),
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
