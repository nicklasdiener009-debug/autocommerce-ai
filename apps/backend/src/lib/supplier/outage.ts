import { randomUUID } from "node:crypto"
import type { SupplierConfig, SupplierId } from "./contract"
import {
  LockContentionError,
  SYNC_LOCK_TTL_SECONDS,
  syncLockKey,
  type LockPort,
} from "./orchestrator/lock"
import type { OpenExceptionInput, ExceptionPort } from "../ops/exception-port"

/**
 * Supplier outage degraded mode (B167-04). Pure rules plus one runner.
 *
 * A supplier is in OUTAGE when the orchestrator has marked it failing (health
 * `failing` or status `failing`: FAILING_AFTER consecutive failed runs, so a
 * single timeout never counts) AND its latest stock sync did not succeed. The
 * outage started at the last successful stock sync (or, if there never was
 * one, at the latest attempt).
 *
 * While in outage:
 * - stock: owned Medusa levels drop to the last-known quantity minus a
 *   safety margin, or to 0 ("unavailable"); never raised. The next stock
 *   feed that applies writes the real level back (sync/stock.ts).
 * - paid orders: the order-ops sweep does not call the supplier connector, so
 *   no attempt is used up; the order stays submission_pending and is woken
 *   again with a growing backoff (workflows/order-ops/flows.ts).
 * - after `alert_after_minutes` one ops exception per supplier and outage.
 * Docs: docs/operations/supplier-outage.md.
 */

export type OutageStockMode = "margin" | "unavailable"

export type OutagePolicy = {
  stock_mode: OutageStockMode
  /** Share of the last-known quantity held back, 0..100. */
  margin_pct: number
  /** Minutes of outage before the ops alert. */
  alert_after_minutes: number
}

export const DEFAULT_OUTAGE_POLICY: OutagePolicy = {
  stock_mode: "margin",
  margin_pct: 50,
  alert_after_minutes: 30,
}

const intIn = (v: string | undefined, lo: number, hi: number, d: number) => {
  if (v === undefined || v.trim() === "") return d
  const n = Number(v)
  return Number.isInteger(n) && n >= lo && n <= hi ? n : d
}

/**
 * SUPPLIER_OUTAGE_STOCK_MODE (margin | unavailable), SUPPLIER_OUTAGE_MARGIN_PCT
 * (0..100), SUPPLIER_OUTAGE_ALERT_MINUTES (1..10080). Invalid values fall back
 * to the defaults; an unknown mode falls back to "unavailable" (the safe side).
 */
export function outagePolicyFromEnv(
  env: NodeJS.ProcessEnv = process.env
): OutagePolicy {
  const mode = (env.SUPPLIER_OUTAGE_STOCK_MODE ?? "").trim().toLowerCase()
  return {
    stock_mode:
      mode === ""
        ? DEFAULT_OUTAGE_POLICY.stock_mode
        : mode === "margin"
          ? "margin"
          : "unavailable",
    margin_pct: intIn(
      env.SUPPLIER_OUTAGE_MARGIN_PCT,
      0,
      100,
      DEFAULT_OUTAGE_POLICY.margin_pct
    ),
    alert_after_minutes: intIn(
      env.SUPPLIER_OUTAGE_ALERT_MINUTES,
      1,
      10_080,
      DEFAULT_OUTAGE_POLICY.alert_after_minutes
    ),
  }
}

export type OutageView = Pick<
  SupplierConfig,
  "status" | "health" | "last_attempted_sync_at" | "last_successful_sync_at"
>

const ms = (iso: string | undefined) => {
  const t = iso ? Date.parse(iso) : Number.NaN
  return Number.isNaN(t) ? null : t
}

/** Start of the current outage, or null when the supplier is not in outage. */
export function outageSince(s: OutageView): Date | null {
  if (s.health !== "failing" && s.status !== "failing") return null
  const attempted = ms(s.last_attempted_sync_at?.stock)
  const succeeded = ms(s.last_successful_sync_at?.stock)
  if (attempted === null) return null // stock never tried: nothing to protect
  if (succeeded !== null && succeeded >= attempted) return null
  return new Date(succeeded ?? attempted)
}

export const outageMinutes = (since: Date, now: Date) =>
  Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000))

/** Level while in outage: never above the last-known quantity. */
export function degradedLevel(
  lastKnown: number | null,
  policy: Pick<OutagePolicy, "stock_mode" | "margin_pct">
): number {
  const q = Math.max(0, Math.trunc(lastKnown ?? 0))
  if (policy.stock_mode === "unavailable") return 0
  const pct = Math.min(Math.max(Math.trunc(policy.margin_pct), 0), 100)
  return Math.floor((q * (100 - pct)) / 100)
}

export const OUTAGE_BACKOFF_MIN_MS = 60_000
export const OUTAGE_BACKOFF_MAX_MS = 15 * 60_000

/** Wait before the next look at a held order: half the outage so far, 1..15 min. */
export function outageBackoffMs(since: Date, now: Date): number {
  const half = Math.floor((now.getTime() - since.getTime()) / 2)
  return Math.min(Math.max(half, OUTAGE_BACKOFF_MIN_MS), OUTAGE_BACKOFF_MAX_MS)
}

/** One alert per supplier and outage (the outage start is part of the key). */
export const outageAlertKey = (supplierId: SupplierId, since: Date) =>
  `supplier_outage:${supplierId}:${Math.floor(since.getTime() / 60_000)}`

/** Exceptions are store-scoped; a supplier serves every store. */
export const OUTAGE_ALERT_STORE_ID = "global"

export type OutageWatchPorts = {
  listSuppliers(): Promise<(OutageView & { id: SupplierId })[]>
  /** Fresh read of one supplier, taken inside the stock run lock. */
  getSupplier(id: SupplierId): Promise<OutageView | null>
  /** The run lock every stock sync holds (orchestrator/lock.ts). */
  lock: LockPort
  /**
   * Lowers owned levels of the supplier's in-stock offers; returns offers
   * lowered. Calls `guard.beforeWrite` before each write batch.
   */
  degradeStock(
    supplierId: SupplierId,
    policy: Pick<OutagePolicy, "stock_mode" | "margin_pct">,
    guard: { beforeWrite(): Promise<void> }
  ): Promise<number>
}

export type OutageWatchRun = {
  suppliers: number
  in_outage: number
  degraded_offers: number
  alerts_opened: number
  failed: number
  /** skipped: a stock run of the supplier held the lock (next pass retries) */
  busy: number
}

/**
 * The degrade writes absolute levels computed from the levels it reads, so it
 * runs under the supplier's stock run lock (IR-W2-207 M1): a stock run that
 * lowers a level can then never be overwritten by a level from before it.
 * Levels are lowered through InventoryPort.lowerLevels under Medusa's item
 * lock, so a fulfilment or reservation in between is respected (IR-W2-217 L2).
 * The outage is checked again inside the lock on a fresh read, because the
 * run that held the lock may have ended it. "busy" when a run holds the lock.
 */
async function degradeUnderStockLock(
  ports: OutageWatchPorts,
  id: SupplierId,
  policy: Pick<OutagePolicy, "stock_mode" | "margin_pct">
): Promise<number | "busy"> {
  const key = syncLockKey(id, "stock")
  const owner = `outage-watch:${randomUUID()}`
  try {
    await ports.lock.acquire(key, owner, SYNC_LOCK_TTL_SECONDS)
  } catch (e) {
    if (e instanceof LockContentionError) return "busy"
    throw e
  }
  try {
    const fresh = await ports.getSupplier(id)
    if (!fresh || !outageSince(fresh)) return 0
    // The lease is not renewed on a timer: it is renewed (and must still be
    // ours) right before each write batch, so a degrade of a large catalogue
    // cannot write after its lease ran out and a stock run took the lock
    // (IR-W2-217 L1). A lost lease throws: nothing more is written, the pass
    // counts the supplier as failed and the next pass retries.
    return await ports.degradeStock(id, policy, {
      beforeWrite: () => ports.lock.acquire(key, owner, SYNC_LOCK_TTL_SECONDS),
    })
  } finally {
    await ports.lock.release(key, owner).catch(() => undefined)
  }
}

/** One pass: degrade stock of every supplier in outage, alert past the limit. */
export async function runOutageWatch(
  ports: OutageWatchPorts,
  exceptions: ExceptionPort | null,
  policy: OutagePolicy,
  now: Date
): Promise<OutageWatchRun> {
  const out: OutageWatchRun = {
    suppliers: 0,
    in_outage: 0,
    degraded_offers: 0,
    alerts_opened: 0,
    failed: 0,
    busy: 0,
  }
  for (const s of await ports.listSuppliers()) {
    out.suppliers++
    const since = outageSince(s)
    if (!since) continue
    out.in_outage++
    try {
      const n = await degradeUnderStockLock(ports, s.id, policy)
      if (n === "busy") out.busy++
      else out.degraded_offers += n
    } catch {
      out.failed++ // the next pass retries
    }
    const minutes = outageMinutes(since, now)
    if (!exceptions || minutes < policy.alert_after_minutes) continue
    const input: OpenExceptionInput = {
      kind: "shipment_delayed",
      severity: "high",
      store_id: OUTAGE_ALERT_STORE_ID,
      subject_type: "supplier",
      subject_id: s.id,
      dedupe_key: outageAlertKey(s.id, since),
      reason_code: "supplier_outage",
      evidence: {
        supplier_id: s.id,
        outage_since: since.toISOString(),
        minutes,
        stock_mode: policy.stock_mode,
        margin_pct: policy.margin_pct,
        doc: "docs/operations/supplier-outage.md",
      },
      responsible_role: "operations",
      recommended_action: "check_supplier_status",
      retry_eligible: false,
      approval_required: false,
    }
    try {
      if ((await exceptions.open(input)).created) out.alerts_opened++
    } catch {
      out.failed++
    }
  }
  return out
}
