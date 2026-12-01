import {
  SCHEDULABLE_STATUSES,
  type RunKind,
  type SupplierConfig,
  type SyncDomain,
} from "../contract"
import { syncLockKey } from "./lock"
import { consecutiveFailures } from "./status"
import {
  SyncRequestError,
  errorCode,
  executeRun,
  updateSupplierState,
  type OrchestratorDeps,
} from "./run"
import type { StoredRun } from "./store"

/**
 * Scheduler rules (supplier-pipeline.md section 11): per-supplier schedules,
 * backoff ×2 per consecutive failure (cap ×16 and 7 days), at most
 * MAX_STARTS_PER_TICK starts per tick, abandoned-run cleanup.
 */

export const MAX_STARTS_PER_TICK = 2
export const MAX_BACKOFF_FACTOR = 16
export const MAX_INTERVAL_MINUTES = 7 * 24 * 60
/** A `running` row younger than this is never treated as abandoned. */
export const ABANDON_GRACE_MS = 60 * 1000

export const DOMAINS: readonly SyncDomain[] = ["catalogue", "stock", "cost"]

export function backoffFactor(failures: number): number {
  return Math.min(2 ** Math.max(0, failures), MAX_BACKOFF_FACTOR)
}

/** Minutes until the next attempt is due after `failures` consecutive failures. */
export function effectiveInterval(everyMinutes: number, failures: number) {
  return Math.min(everyMinutes * backoffFactor(failures), MAX_INTERVAL_MINUTES)
}

export type Candidate = {
  supplier_id: string
  domain: SyncDomain
  kind: Exclude<RunKind, "validation_only" | "recovery">
  every_minutes: number
  last_attempt_at: Date | null
  failures: number
  running: boolean
}

export function isDue(c: Candidate, now: Date): boolean {
  if (c.running) return false
  if (!c.last_attempt_at) return true
  const waited = (now.getTime() - c.last_attempt_at.getTime()) / 60000
  return waited >= effectiveInterval(c.every_minutes, c.failures)
}

/** Due candidates, most overdue first (never attempted first), at most `max`. */
export function selectDue(
  candidates: Candidate[],
  now: Date,
  max = MAX_STARTS_PER_TICK
): Candidate[] {
  const overdue = (c: Candidate) =>
    c.last_attempt_at
      ? now.getTime() -
        c.last_attempt_at.getTime() -
        effectiveInterval(c.every_minutes, c.failures) * 60000
      : Number.MAX_SAFE_INTEGER
  return candidates
    .filter((c) => isDue(c, now))
    .sort(
      (a, b) =>
        overdue(b) - overdue(a) ||
        a.supplier_id.localeCompare(b.supplier_id) ||
        a.domain.localeCompare(b.domain)
    )
    .slice(0, max)
}

/** Whether the supplier can run the domain on a schedule at all. */
export function schedulable(s: SupplierConfig, domain: SyncDomain): boolean {
  if (!SCHEDULABLE_STATUSES.includes(s.status)) return false
  if (s.feed.kind === "upload") return false // needs an operator's file
  if (!s.schedule?.[domain]) return false
  const caps = s.capabilities
  if (domain === "catalogue") return caps.products || caps.product_updates
  if (domain === "stock") return caps.stock
  return caps.prices
}

export async function candidatesFor(
  deps: OrchestratorDeps,
  suppliers: SupplierConfig[]
): Promise<Candidate[]> {
  const out: Candidate[] = []
  for (const s of suppliers) {
    for (const domain of DOMAINS) {
      if (!schedulable(s, domain)) continue
      const runs = await deps.store.listRuns(
        { supplier_id: s.id, domain, exclude_kinds: ["validation_only"] },
        20
      )
      const lastRun = runs[0] ? new Date(runs[0].started_at) : null
      const reg = s.last_attempted_sync_at?.[domain]
      const regAt = reg ? new Date(reg) : null
      const last =
        lastRun && regAt
          ? new Date(Math.max(lastRun.getTime(), regAt.getTime()))
          : (lastRun ?? regAt)
      let kind: Candidate["kind"] =
        domain === "stock"
          ? "stock_only"
          : domain === "cost"
            ? "price_only"
            : "full_import"
      if (domain === "catalogue") {
        const hasCheckpoint = runs.some(
          (r) => r.status === "succeeded" && r.checkpoint_out
        )
        if (s.capabilities.product_updates && hasCheckpoint)
          kind = "incremental"
        else if (!s.capabilities.products) continue
      }
      out.push({
        supplier_id: s.id,
        domain,
        kind,
        every_minutes: s.schedule[domain]!.every_minutes,
        last_attempt_at: last,
        failures: consecutiveFailures(runs.map((r) => r.status)),
        running: runs.some(
          (r) => r.status === "running" || r.status === "queued"
        ),
      })
    }
  }
  return out
}

/**
 * Marks `running`/`queued` rows whose lock is free as failed (`abandoned`): a
 * live run always holds its lock, which a crashed process loses after at most
 * the lease (300 s).
 */
export async function cleanupAbandoned(
  deps: OrchestratorDeps
): Promise<StoredRun[]> {
  const open = await deps.store.listRuns({ status: ["running", "queued"] }, 100)
  const now = deps.now()
  const cleaned: StoredRun[] = []
  for (const run of open) {
    if (now.getTime() - new Date(run.started_at).getTime() < ABANDON_GRACE_MS) {
      continue
    }
    const key = syncLockKey(run.supplier_id, run.domain)
    const probe = `cleanup-${run.id}`
    try {
      await deps.lock.acquire(key, probe, 30)
    } catch {
      continue // still held (or locking down): leave it
    }
    try {
      const patch: Partial<StoredRun> = {
        status: "failed",
        finished_at: now.toISOString(),
        error_summary: { ...run.error_summary, abandoned: 1 },
      }
      await deps.store.updateRun(run.id, patch)
      await deps.store.addEvents([
        {
          supplier_id: run.supplier_id,
          run_id: run.id,
          domain: run.domain,
          type: "run_failed",
          code: "abandoned",
          occurred_at: now.toISOString(),
        },
      ])
      const done = { ...run, ...patch } as StoredRun
      if (run.kind !== "validation_only") {
        await updateSupplierState(deps, done).catch(() => undefined)
      }
      cleaned.push(done)
      deps.logger.warn("supplier_sync.run_abandoned", {
        run_id: run.id,
        supplier_id: run.supplier_id,
      })
    } finally {
      await deps.lock.release(key, probe).catch(() => undefined)
    }
  }
  return cleaned
}

export type TickResult = {
  abandoned: number
  started: {
    supplier_id: string
    domain: SyncDomain
    run_id?: string
    status?: string
    code?: string
  }[]
}

/** One scheduler tick: cleanup, then up to MAX_STARTS_PER_TICK due runs in parallel. */
export async function schedulerTick(
  deps: OrchestratorDeps
): Promise<TickResult> {
  const abandoned = await cleanupAbandoned(deps)
  const suppliers = await deps.ports.registry.listSuppliers({
    status: [...SCHEDULABLE_STATUSES],
  })
  const due = selectDue(await candidatesFor(deps, suppliers), deps.now())
  const settled = await Promise.allSettled(
    due.map((c) =>
      executeRun(deps, {
        supplier_id: c.supplier_id,
        kind: c.kind,
        trigger: "scheduled",
      })
    )
  )
  const started = settled.map((s, i) => {
    const c = due[i]
    if (s.status === "fulfilled") {
      return {
        supplier_id: c.supplier_id,
        domain: c.domain,
        run_id: s.value.id,
        status: s.value.status,
      }
    }
    const code =
      s.reason instanceof SyncRequestError ? s.reason.code : errorCode(s.reason)
    deps.logger.warn("supplier_sync.scheduled_start_failed", {
      supplier_id: c.supplier_id,
      domain: c.domain,
      code,
    })
    return { supplier_id: c.supplier_id, domain: c.domain, code }
  })
  return { abandoned: abandoned.length, started }
}
