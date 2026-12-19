import { createHash, randomUUID } from "node:crypto"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../log"
import {
  ConnectorError,
  KIND_DOMAIN,
  MANUAL_RUN_STATUSES,
  SCHEDULABLE_STATUSES,
  hasPriceSource,
  hasProductSource,
  hasProductUpdateSource,
  hasStockSource,
  type ApplyResult,
  type CanonicalProduct,
  type Checkpoint,
  type ConnectorContext,
  type CostObservation,
  type MapContext,
  type MapResult,
  type QuarantineCode,
  type Page,
  type QuarantinedRecord,
  type RawRecord,
  type ReliabilityEventType,
  type RunKind,
  type RunTrigger,
  type SafeLogger,
  type StockObservation,
  type SupplierConfig,
  type SyncDomain,
} from "../contract"
import { SUPPLIER_SYNC_MODULE } from "../../../modules/supplier-sync"
import {
  LockContentionError,
  LockUnavailableError,
  SYNC_LOCK_TTL_SECONDS,
  medusaLock,
  syncLockKey,
  type LockPort,
} from "./lock"
import {
  PipelineNotWiredError,
  SyncRequestError,
  type Connector,
  type SupplierPipelinePorts,
} from "./ports"
import { resolvePorts } from "./wiring"
import {
  FAILING_AFTER,
  consecutiveFailures,
  decideStatus,
  emptyCounts,
  healthFrom,
} from "./status"
import { checkAfterSync } from "../../validation/expiry/medusa"
import { refreshQuality } from "../quality/refresh"
import {
  serviceStore,
  type StoredRun,
  type SyncEvent,
  type SyncStore,
} from "./store"

/**
 * The supplier sync orchestrator (supplier-pipeline.md section 11): runs one
 * connector through the domain services under a per-supplier, per-domain
 * lock, stores a checkpoint after each applied page, records reliability
 * events and the run report, and updates supplier health and status.
 */

export type SyncRequest = {
  supplier_id: string
  kind: RunKind
  trigger: RunTrigger
  /** Required meaning for `validation_only` and `recovery`; default catalogue. */
  domain?: SyncDomain
  /** Feed content for `feed.kind = "upload"` suppliers. */
  upload?: string
  confirm_updates?: boolean
}

/** A request that cannot start a run (no run is recorded). */
export { SyncRequestError } from "./ports"

/** Stops the page loop: lock lost or run budget exceeded. */
class RunStop extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = "RunStop"
  }
}

export type OrchestratorDeps = {
  ports: SupplierPipelinePorts
  store: SyncStore
  lock: LockPort
  logger: SafeLogger
  now(): Date
  /** Total time a run may take (default 30 min); then it stops as `run_timeout`. */
  run_budget_ms?: number
  /** Lease renewal interval (default a third of the 300 s lease). */
  lock_renew_ms?: number
  /** Called after a writing run is stored (quality refresh); errors are logged only. */
  after_run?(run: StoredRun): Promise<void>
}

/** Lease heartbeat (security review M2): every 60 s, well inside the 300 s lease. */
export const LEASE_RENEW_MS = 60_000

/** Safety net beside the connector's own `max_pages` (section 5). */
export const MAX_PAGES_PER_RUN = 1000
/** Quarantine records kept on the run row; counts hold the total. */
export const QUARANTINE_STORED = 500
const DEFAULT_RUN_BUDGET_MS = 30 * 60 * 1000

/**
 * Codes of stock/cost results that have no input observation (CEO decision
 * D3, PROMPT-004): an offer absent from a complete snapshot, a cost missing
 * from a full price snapshot.
 */
export const DERIVED_RESULT_CODES: readonly string[] = [
  "absent_from_snapshot",
  "cost_missing",
]

/** Warning a mapper sets when it passed supplier text through unnormalised. */
export const RAW_UNNORMALISED = "raw_unnormalised"

/**
 * Review AG8-30: a mapped record still carrying raw, unnormalised supplier
 * text never reaches the catalogue, stock or cost services. It is rejected
 * (quarantined) with `pipeline_not_wired` until the normalising hooks are wired.
 */
export function guardRaw<T>(
  m: MapResult<T>,
  supplierId: string,
  raw: RawRecord
): MapResult<T> {
  if (!m.ok || !m.warnings.includes(RAW_UNNORMALISED)) return m
  return {
    ok: false,
    quarantine: {
      supplier_id: supplierId,
      position: raw.position,
      errors: [
        {
          code: "pipeline_not_wired" as QuarantineCode,
          path: "",
          message: "record not normalised; normalisation is not wired",
        },
      ],
    },
  }
}

/**
 * Security review L5: a cursor that is a URL with a query string (link
 * pagination) may carry tokens, so it is never persisted; recovery then
 * restarts the fetch from the beginning (applies are idempotent).
 */
export function safeCheckpoint(cp: Checkpoint, runId: string): Checkpoint {
  const out: Checkpoint = { ...cp, run_id: runId }
  if (
    out.cursor &&
    /^[a-z][a-z0-9+.-]*:\/\//i.test(out.cursor) &&
    out.cursor.includes("?")
  ) {
    delete out.cursor
  }
  return out
}

/** Adds the optional D2 timing fields (contract v1.2) to stock/cost options. */
export function withTiming<T extends object>(
  opts: T,
  timing: { feed_generated_at?: string; run_started_at: string }
): T {
  const out: Record<string, unknown> = {
    ...opts,
    run_started_at: timing.run_started_at,
  }
  if (timing.feed_generated_at) out.feed_generated_at = timing.feed_generated_at
  return out as T
}

export function isDerived(r: ApplyResult, inputs: Set<string>): boolean {
  return (
    (!!r.code && DERIVED_RESULT_CODES.includes(r.code)) ||
    !inputs.has(r.external_variant_id)
  )
}

const EVENT_FOR_CODE: Record<string, ReliabilityEventType> = {
  auth_failed: "auth_failed",
  rate_limited: "rate_limited",
  timeout: "timeout",
  unavailable: "unavailable",
  invalid_response: "invalid_response",
  parse_error: "invalid_response",
}

/** Short, safe code for any thrown value: never a message, stack or input. */
export function errorCode(e: unknown): string {
  if (e instanceof ConnectorError) return e.code
  if (e instanceof RunStop) return e.code
  if (e instanceof PipelineNotWiredError) return e.code
  if (e instanceof Error && e.name === "AbortError") return "run_timeout"
  if (e instanceof Error && /^[A-Za-z]+Error$/.test(e.name))
    return `unexpected_${e.name}`.toLowerCase()
  return "unexpected_error"
}

type Plan = {
  supplier: SupplierConfig
  domain: SyncDomain
  effective_kind: Exclude<RunKind, "recovery">
  checkpoint_in?: Checkpoint
  attempt: number
  recovers_run_id?: string
}

function resolveDomain(req: SyncRequest): SyncDomain {
  if (req.kind === "validation_only" || req.kind === "recovery") {
    return req.domain ?? "catalogue"
  }
  const domain = KIND_DOMAIN[req.kind]
  if (req.domain && req.domain !== domain) {
    throw new SyncRequestError(
      "invalid_request",
      `kind ${req.kind} belongs to domain ${domain}`,
      400
    )
  }
  return domain
}

/** Default writing kind of a domain (a validation run fetches like it). */
function writerKind(
  domain: SyncDomain,
  supplier: SupplierConfig
): Exclude<RunKind, "recovery" | "validation_only"> {
  if (domain === "stock") return "stock_only"
  if (domain === "cost") return "price_only"
  return "full_import"
}

async function gate(deps: OrchestratorDeps, req: SyncRequest) {
  const supplier = await deps.ports.registry.getSupplier(req.supplier_id)
  if (!supplier) {
    throw new SyncRequestError("not_found", "supplier not found", 404)
  }
  const allowed =
    req.trigger === "scheduled" ? SCHEDULABLE_STATUSES : MANUAL_RUN_STATUSES
  if (!allowed.includes(supplier.status)) {
    throw new SyncRequestError(
      "supplier_not_runnable",
      `a ${supplier.status} supplier is not synchronised`,
      409
    )
  }
  if (supplier.status === "paused" && req.kind !== "validation_only") {
    throw new SyncRequestError(
      "supplier_paused",
      "a paused supplier allows validation-only runs only",
      409
    )
  }
  const isUpload =
    supplier.integration_type !== "rest_api" && supplier.feed.kind === "upload"
  if (isUpload && !req.upload) {
    throw new SyncRequestError(
      "upload_required",
      "this supplier's feed is uploaded: send the feed content",
      400
    )
  }
  if (!isUpload && req.upload !== undefined) {
    throw new SyncRequestError(
      "upload_not_allowed",
      "this supplier's feed is not an upload feed",
      400
    )
  }
  return supplier
}

async function plan(
  deps: OrchestratorDeps,
  req: SyncRequest,
  supplier: SupplierConfig,
  domain: SyncDomain
): Promise<Plan> {
  const base = { supplier, domain, attempt: 1 }
  if (req.kind === "validation_only") {
    return { ...base, effective_kind: "validation_only" }
  }
  if (req.kind === "incremental") {
    const [last] = await deps.store.listRuns(
      {
        supplier_id: supplier.id,
        domain: "catalogue",
        status: ["succeeded"],
        exclude_kinds: ["validation_only"],
      },
      1
    )
    if (!last?.checkpoint_out) {
      throw new SyncRequestError(
        "no_checkpoint",
        "no successful catalogue run with a checkpoint yet: run full_import first",
        409
      )
    }
    return {
      ...base,
      effective_kind: "incremental",
      checkpoint_in: { ...last.checkpoint_out, cursor: undefined },
    }
  }
  if (req.kind === "recovery") {
    const [last] = await deps.store.listRuns(
      {
        supplier_id: supplier.id,
        domain,
        status: ["succeeded", "partial", "failed", "cancelled"],
        exclude_kinds: ["validation_only"],
      },
      1
    )
    if (!last || (last.status !== "partial" && last.status !== "failed")) {
      throw new SyncRequestError(
        "nothing_to_recover",
        "the latest run of this domain did not fail",
        409
      )
    }
    const stored = await deps.store.getCheckpoint(supplier.id, domain)
    // Resume from the page the failed run stored; else from where it began.
    const checkpoint_in =
      stored && stored.run_id === last.id ? stored : last.checkpoint_in
    return {
      ...base,
      effective_kind:
        last.effective_kind === "validation_only"
          ? writerKind(domain, supplier)
          : last.effective_kind,
      checkpoint_in,
      attempt: (last.attempt ?? 1) + 1,
      recovers_run_id: last.id,
    }
  }
  return { ...base, effective_kind: req.kind }
}

function capabilityMissing(p: Plan, connector: Connector): boolean {
  const caps = p.supplier.capabilities
  const kind =
    p.effective_kind === "validation_only"
      ? writerKind(p.domain, p.supplier)
      : p.effective_kind
  switch (kind) {
    case "full_import":
      return !caps.products || !hasProductSource(connector)
    case "incremental":
      return !caps.product_updates || !hasProductUpdateSource(connector)
    case "stock_only":
      return !caps.stock || !hasStockSource(connector)
    case "price_only":
      return !caps.prices || !hasPriceSource(connector)
  }
}

function fetcher(
  p: Plan,
  connector: Connector,
  ctx: ConnectorContext
): (cursor?: string) => Promise<Page<RawRecord>> {
  const kind =
    p.effective_kind === "validation_only"
      ? writerKind(p.domain, p.supplier)
      : p.effective_kind
  switch (kind) {
    case "full_import":
      return (c) => connector.fetchProducts!(ctx, c)
    case "incremental":
      return (c) =>
        connector.fetchProductUpdates!(ctx, {
          ...(p.checkpoint_in as Checkpoint),
          cursor: c,
        })
    case "stock_only":
      return (c) => connector.fetchStock!(ctx, c)
    case "price_only":
      return (c) => connector.fetchPrices!(ctx, c)
  }
}

const bump = (m: Record<string, number>, code: string, n = 1) => {
  m[code] = (m[code] ?? 0) + n
}

/**
 * The run's lease on its lock (review AG8-23): renewed on a timer for the
 * whole run, not only between pages, so a long catalogue import or snapshot
 * apply cannot outlive it. A failed renewal marks the lease lost and aborts
 * the connector; `check()` renews now and throws `lock_lost` before any
 * commit phase.
 */
export type Lease = {
  readonly lost: boolean
  readonly signal: AbortSignal
  check(): Promise<void>
  stop(): void
}

export function startLease(
  deps: Pick<OrchestratorDeps, "lock" | "lock_renew_ms">,
  key: string,
  owner: string
): Lease {
  const ctl = new AbortController()
  let lost = false
  const renew = async () => {
    try {
      await deps.lock.acquire(key, owner, SYNC_LOCK_TTL_SECONDS)
    } catch {
      lost = true
      ctl.abort()
    }
  }
  const timer = setInterval(() => {
    if (!lost) void renew()
  }, deps.lock_renew_ms ?? LEASE_RENEW_MS)
  timer.unref?.()
  return {
    get lost() {
      return lost
    },
    signal: ctl.signal,
    async check() {
      if (!lost) await renew()
      if (lost) throw new RunStop("lock_lost")
    },
    stop: () => clearInterval(timer),
  }
}

/**
 * Runs one sync and returns its stored report. Throws `SyncRequestError`
 * (nothing recorded) when the run cannot start: unknown or non-runnable
 * supplier, bad request, lock held (`sync_in_progress`) or unavailable.
 */
export async function executeRun(
  deps: OrchestratorDeps,
  req: SyncRequest,
  hooks: { onStarted?(run: StoredRun): void } = {}
): Promise<StoredRun> {
  const domain = resolveDomain(req)
  const supplier = await gate(deps, req)
  const key = syncLockKey(supplier.id, domain)
  const owner = randomUUID()
  try {
    await deps.lock.acquire(key, owner, SYNC_LOCK_TTL_SECONDS)
  } catch (e) {
    if (e instanceof LockContentionError) {
      throw new SyncRequestError("sync_in_progress", e.message, 409)
    }
    throw new SyncRequestError(
      "lock_unavailable",
      new LockUnavailableError().message,
      503
    )
  }
  try {
    const p = await plan(deps, req, supplier, domain)
    const run = await deps.store.createRun({
      supplier_id: supplier.id,
      domain,
      kind: req.kind,
      effective_kind: p.effective_kind,
      trigger: req.trigger,
      status: "running",
      started_at: deps.now().toISOString(),
      attempt: p.attempt,
      recovers_run_id: p.recovers_run_id ?? null,
      checkpoint_in: p.checkpoint_in,
      counts: emptyCounts(),
      error_summary: {},
      source_meta: {},
      quarantine: [],
    })
    hooks.onStarted?.(run)
    const lease = startLease(deps, key, owner)
    try {
      return await execute(deps, req, p, run, lease)
    } finally {
      lease.stop()
    }
  } finally {
    await deps.lock.release(key, owner).catch(() => undefined)
  }
}

async function execute(
  deps: OrchestratorDeps,
  req: SyncRequest,
  p: Plan,
  run: StoredRun,
  lease: Lease
): Promise<StoredRun> {
  const { ports, logger } = deps
  const { supplier, domain } = p
  const counts = run.counts
  const errors: Record<string, number> = {}
  const quarantine: QuarantinedRecord[] = []
  const events: SyncEvent[] = []
  const validationOnly = p.effective_kind === "validation_only"
  const hash = createHash("sha256")
  let pages = 0
  let feedGeneratedAt: string | undefined
  let fetchComplete = false
  let aborted = false
  let fatal = false
  let checkpointOut: Checkpoint | undefined
  let catalogueRunId: string | undefined
  const event = (type: ReliabilityEventType, code?: string) =>
    events.push({
      supplier_id: supplier.id,
      run_id: run.id,
      domain,
      type,
      code: code ?? null,
      occurred_at: deps.now().toISOString(),
    })
  const quarantined = (q: QuarantinedRecord) => {
    counts.quarantined += 1
    for (const e of q.errors) bump(errors, e.code)
    if (quarantine.length < QUARANTINE_STORED) quarantine.push(q)
  }
  const derived: Record<string, number> = {}
  let unusable = 0
  const tally = (results: ApplyResult[], inputs: Set<string>) => {
    for (const r of results) {
      // Results without an input observation (full reconciliation,
      // `cost_missing`) are derived: reported apart, never as records.
      if (isDerived(r, inputs)) {
        bump(derived, r.code ?? `derived_${r.outcome}`)
        continue
      }
      switch (r.outcome) {
        case "applied":
          counts.applied += 1
          break
        case "unchanged":
          counts.unchanged += 1
          break
        case "stale_update":
          counts.stale += 1
          bump(errors, "stale_update")
          break
        case "not_linked":
          // No linked variant: not applied and not unchanged (review AG8-26);
          // counts against the run like quarantine (status rule).
          unusable += 1
          bump(errors, r.outcome)
          break
        case "pending_review":
          // Stored for an operator; the current value stays (unchanged).
          counts.unchanged += 1
          bump(errors, r.outcome)
          break
        case "rejected":
          counts.quarantined += 1
          bump(errors, r.code ?? "rejected")
          break
        case "failed":
          counts.failed += 1
          bump(errors, r.code ?? "apply_failed")
          break
      }
    }
  }

  const ctl = new AbortController()
  const budget = setTimeout(
    () => ctl.abort(),
    deps.run_budget_ms ?? DEFAULT_RUN_BUDGET_MS
  )
  budget.unref?.()
  const products: CanonicalProduct[] = []
  const observations: (StockObservation | CostObservation)[] = []
  // Stock/cost runs of full-snapshot suppliers apply once at the end (the
  // reconciliation needs the complete set); everything else per page.
  const fullSnapshot =
    (domain === "stock" && supplier.capabilities.stock_full_snapshot) ||
    (domain === "cost" && supplier.capabilities.prices_full_snapshot)
  // Stock is always collected and applied once per run (IR-W2-130 H1): the
  // stock_mass_zero guard must see the whole run's zeroing set, never one
  // page at a time (pages could zero most SKUs below the threshold each).
  const collectAll =
    domain === "catalogue" || domain === "stock" || fullSnapshot

  const applyObservations = async (
    batch: (StockObservation | CostObservation)[],
    complete: boolean,
    feed_generated_at: string | undefined
  ) => {
    // Ordering inputs of contract v1.2 (D2): the feed's generation time for
    // `feed_timestamp`, the run start for `arrival`.
    const timing = { feed_generated_at, run_started_at: run.started_at }
    if (!batch.length) return
    const inputs = new Set(batch.map((o) => o.external_variant_id))
    if (domain === "stock") {
      tally(
        await ports.stock.applyStock(
          supplier.id,
          batch as StockObservation[],
          withTiming(
            {
              mode: complete ? "full_reconciliation" : "incremental",
              run_id: run.id,
              complete_snapshot: complete,
            },
            timing
          )
        ),
        inputs
      )
    } else {
      tally(
        await ports.cost.applyCosts(
          supplier.id,
          batch as CostObservation[],
          withTiming({ run_id: run.id, complete_snapshot: complete }, timing)
        ),
        inputs
      )
    }
  }

  try {
    let connector: Connector
    try {
      connector = ports.connectorFor(supplier)
    } catch (e) {
      throw e instanceof ConnectorError || e instanceof PipelineNotWiredError
        ? e
        : new ConnectorError(
            "config_invalid",
            "connector configuration invalid"
          )
    }
    if (capabilityMissing(p, connector)) {
      throw new ConnectorError(
        "capability_missing",
        `supplier has no ${domain} source for this run kind`
      )
    }
    const mapper = ports.mapperFor(supplier)
    // Per-run context (security review M1): built by the registry layer
    // with the supplier's own rate limiter and secret binding; unwired, it
    // throws pipeline_not_wired (no shared fallback).
    const ctxInput = {
      supplier,
      logger,
      signal: AbortSignal.any([ctl.signal, lease.signal]),
      now: deps.now,
      run_id: run.id,
      upload: req.upload,
    }
    const ctx: ConnectorContext = ports.connectorContext(ctxInput)
    const mapCtx: MapContext = {
      supplier,
      run_id: run.id,
      observed_at: deps.now().toISOString(),
    }
    const fetchPage = fetcher(p, connector, ctx)
    let cursor = p.checkpoint_in?.cursor
    if (req.upload !== undefined) hash.update(req.upload, "utf8")

    for (;;) {
      if (lease.lost) throw new RunStop("lock_lost")
      if (ctl.signal.aborted) throw new RunStop("run_timeout")
      const page = await fetchPage(cursor)
      pages += 1
      if (req.upload === undefined) hash.update(JSON.stringify(page.items))
      feedGeneratedAt = page.feed_generated_at ?? feedGeneratedAt
      counts.fetched += page.items.length

      const pageBatch: (StockObservation | CostObservation)[] = []
      for (const raw of page.items) {
        if (domain === "catalogue") {
          const m = guardRaw(mapper.product(raw, mapCtx), supplier.id, raw)
          if (m.ok) {
            counts.valid += 1
            products.push(m.value)
          } else quarantined(m.quarantine)
        } else {
          const m = guardRaw<StockObservation | CostObservation>(
            domain === "stock"
              ? mapper.stock(raw, mapCtx)
              : mapper.cost(raw, mapCtx),
            supplier.id,
            raw
          )
          if (m.ok) {
            counts.valid += 1
            pageBatch.push(m.value)
          } else quarantined(m.quarantine)
        }
      }

      if (!validationOnly && !collectAll) {
        await lease.check()
        try {
          await applyObservations(pageBatch, false, feedGeneratedAt)
        } catch (e) {
          counts.failed += pageBatch.length
          bump(errors, errorCode(e))
          aborted = true
          break
        }
        if (page.checkpoint) {
          checkpointOut = safeCheckpoint(page.checkpoint, run.id)
          await deps.store.saveCheckpoint(supplier.id, domain, checkpointOut)
        }
      } else {
        observations.push(...pageBatch)
        if (page.checkpoint) {
          checkpointOut = safeCheckpoint(page.checkpoint, run.id)
        }
      }

      if (!page.next_cursor) {
        fetchComplete = true
        break
      }
      if (pages >= MAX_PAGES_PER_RUN) {
        throw new ConnectorError("pagination_limit", "too many pages")
      }
      cursor = page.next_cursor
    }
  } catch (e) {
    const code = lease.lost ? "lock_lost" : errorCode(e)
    bump(errors, code)
    const ev = EVENT_FOR_CODE[code]
    if (ev) event(ev, code)
    if (
      e instanceof ConnectorError &&
      (e.code === "capability_missing" || e.code === "config_invalid")
    ) {
      fatal = true
    }
    if (e instanceof PipelineNotWiredError) fatal = true
  }

  if (
    fetchComplete &&
    counts.fetched === 0 &&
    !supplier.mapping.empty_feed_valid
  ) {
    bump(errors, "empty_feed")
    fatal = true
  }

  // Collected batches: applied once (also after a fetch error: each item is
  // independently correct and stays applied, the run is then partial).
  let leaseHeld = true
  if (!validationOnly && !fatal && !aborted) {
    try {
      await lease.check()
    } catch {
      leaseHeld = false
      if (!errors.lock_lost) bump(errors, "lock_lost")
      aborted = true
    }
  }
  if (!validationOnly && !fatal && !aborted && leaseHeld) {
    try {
      if (domain === "catalogue" && products.length) {
        const res = await ports.catalogue.applyProducts(supplier.id, products, {
          run_id: run.id,
          apply: true,
          confirm_updates: !!req.confirm_updates,
        })
        catalogueRunId = res.catalogue_import_run_id
        for (const q of res.quarantine) {
          // Rejected by the catalogue rules: counted as quarantined, not valid.
          counts.valid -= 1
          quarantined(q)
        }
        const c = res.counts
        counts.applied += c.applied ?? 0
        // Products held for an operator: import confirmations and GTIN
        // changes waiting for confirmation (C's `gtin_needs_confirmation`).
        const held =
          (c.needs_confirmation ?? 0) + (c.gtin_needs_confirmation ?? 0)
        counts.unchanged += (c.unchanged ?? 0) + held
        if (held) bump(errors, "needs_confirmation", held)
        if (c.conflict) {
          counts.quarantined += c.conflict
          bump(errors, "conflict", c.conflict)
        }
        counts.failed += c.failed ?? 0
        if (res.status === "failed" && !c.applied) {
          const rest =
            counts.valid -
            (c.applied ?? 0) -
            (c.unchanged ?? 0) -
            held -
            (c.conflict ?? 0) -
            (c.failed ?? 0)
          if (rest > 0) counts.failed += rest
          bump(errors, "catalogue_import_failed")
        }
      } else if (domain !== "catalogue" && collectAll) {
        await applyObservations(
          observations,
          fetchComplete && fullSnapshot,
          feedGeneratedAt
        )
      }
      if (fetchComplete && collectAll && checkpointOut && counts.failed === 0) {
        await deps.store.saveCheckpoint(supplier.id, domain, checkpointOut)
      }
    } catch (e) {
      counts.failed +=
        domain === "catalogue" ? products.length : observations.length
      bump(errors, errorCode(e))
      aborted = true
    }
  }

  // Staleness is time based: checked after every stock/cost run, also a
  // failed one (a failing feed is exactly when offers go stale). It flags
  // offers and never changes a stock level or cost.
  if (!validationOnly && domain !== "catalogue") {
    try {
      const svc = domain === "stock" ? ports.stock : ports.cost
      const n = await svc.markStale(supplier.id, deps.now())
      if (n > 0) {
        bump(errors, "stale_offers", n)
        event("stale_feed", `${domain}_stale`)
      }
    } catch (e) {
      bump(errors, `mark_stale_${errorCode(e)}`)
    }
  }

  clearTimeout(budget)
  if (ctl.signal.aborted && !errors.run_timeout) {
    // The budget ran out during the final apply or stale check.
    bump(errors, "run_timeout")
    aborted = true
  }
  const status = decideStatus({
    counts,
    fetch_complete: fetchComplete,
    aborted,
    validation_only: validationOnly,
    fail_ratio: supplier.mapping.quarantine_fail_ratio,
    fatal,
    unusable,
  })
  event(
    status === "succeeded"
      ? "run_succeeded"
      : status === "partial"
        ? "run_partial"
        : "run_failed"
  )
  const finished: Partial<StoredRun> = {
    status,
    finished_at: deps.now().toISOString(),
    counts,
    error_summary: errors,
    derived_results: derived,
    checkpoint_out: checkpointOut,
    source_meta: {
      feed_sha256: pages > 0 ? hash.digest("hex") : undefined,
      pages,
      feed_generated_at: feedGeneratedAt,
    },
    catalogue_import_run_id: catalogueRunId,
    quarantine,
  }
  // A run whose row was meanwhile marked abandoned (lease lost) never
  // overwrites that status (review AG8-23).
  const current = await deps.store.getRun(run.id)
  if (current && current.status !== "running") {
    logger.warn("supplier_sync.run_row_closed", {
      run_id: run.id,
      status: current.status,
    })
    return current
  }
  await deps.store.updateRun(run.id, finished)
  await deps.store.addEvents(events)
  const stored: StoredRun = { ...run, ...finished } as StoredRun

  if (!validationOnly) {
    await updateSupplierState(deps, stored).catch((e) =>
      logger.warn("supplier_sync.state_update_failed", {
        run_id: run.id,
        code: errorCode(e),
      })
    )
    if (deps.after_run) {
      await deps.after_run(stored).catch((e) =>
        logger.warn("supplier_sync.after_run_failed", {
          run_id: run.id,
          code: errorCode(e),
        })
      )
    }
  }
  logger.info("supplier_sync.run_finished", {
    run_id: run.id,
    supplier_id: supplier.id,
    domain,
    kind: req.kind,
    status,
    fetched: counts.fetched,
    applied: counts.applied,
    quarantined: counts.quarantined,
    failed: counts.failed,
  })
  return stored
}

/**
 * Registry bookkeeping after a writing run: last attempt/success per domain,
 * health, and the `failing` transitions of section 11 (active → failing after
 * FAILING_AFTER consecutive failed runs, failing → active after a success).
 * Paused, configured or disabled suppliers keep their status.
 */
export async function updateSupplierState(
  deps: OrchestratorDeps,
  run: StoredRun
) {
  const recent = await deps.store.listRuns(
    { supplier_id: run.supplier_id, exclude_kinds: ["validation_only"] },
    50
  )
  const latest = new Map<SyncDomain, StoredRun>()
  for (const r of recent) {
    if (r.status === "running" || r.status === "queued") continue
    if (!latest.has(r.domain)) latest.set(r.domain, r)
  }
  const streak = consecutiveFailures(recent.map((r) => r.status))
  const health = healthFrom(
    [...latest.values()].map((r) => r.status),
    streak
  )
  await deps.ports.registry.recordSyncAttempt(run.supplier_id, run.domain, {
    attempted_at: new Date(run.started_at),
    succeeded: run.status === "succeeded",
    health,
  })
  const fresh = await deps.ports.registry.getSupplier(run.supplier_id)
  if (!fresh) return
  if (fresh.status === "active" && streak >= FAILING_AFTER) {
    await deps.ports.registry.setStatus(
      run.supplier_id,
      "failing",
      "orchestrator"
    )
  } else if (fresh.status === "failing" && run.status === "succeeded") {
    await deps.ports.registry.setStatus(
      run.supplier_id,
      "active",
      "orchestrator"
    )
  }
}

type Logger = { info(m: string): void; warn(m: string): void }

/** Codes and counts only, through the redacting `formatLog`. */
export function safeLogger(logger: Logger): SafeLogger {
  return {
    info: (code, fields = {}) =>
      logger.info(formatLog("supplier-sync", code, fields)),
    warn: (code, fields = {}) =>
      logger.warn(formatLog("supplier-sync", code, fields)),
  }
}

export function containerDeps(container: MedusaContainer): OrchestratorDeps {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const deps: OrchestratorDeps = {
    ports: resolvePorts(container),
    store: serviceStore(container.resolve(SUPPLIER_SYNC_MODULE)),
    lock: medusaLock(container),
    logger: safeLogger(logger),
    now: () => new Date(),
  }
  deps.after_run = async (run) => {
    checkAfterSync(container, run.supplier_id)
    await refreshQuality(deps, run.supplier_id)
  }
  return deps
}

/** `runSync(container, request)` → stored run report (brief AG-004-06 task 2). */
export async function runSync(
  container: MedusaContainer,
  req: SyncRequest,
  deps: OrchestratorDeps = containerDeps(container)
): Promise<StoredRun> {
  return executeRun(deps, req)
}

/**
 * Connection check (admin `validate`): the connector's own check with the
 * same context as a run; nothing is fetched into the pipeline or written.
 * The answer carries codes only (never URLs, headers or bodies).
 */
export async function validateSupplierConnection(
  deps: OrchestratorDeps,
  supplierId: string
) {
  const supplier = await deps.ports.registry.getSupplier(supplierId)
  if (!supplier)
    throw new SyncRequestError("not_found", "supplier not found", 404)
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), 60_000)
  t.unref?.()
  try {
    const connector = deps.ports.connectorFor(supplier)
    const check = await connector.validateConnection(
      deps.ports.connectorContext({
        supplier,
        logger: deps.logger,
        signal: ctl.signal,
        now: deps.now,
        run_id: `validate-${randomUUID()}`,
      })
    )
    const declared = supplier.capabilities
    const mismatched = (
      Object.keys(declared) as (keyof typeof declared)[]
    ).filter((k) => declared[k] && !check.capabilities[k])
    return {
      ok: check.ok && mismatched.length === 0,
      code: check.ok
        ? mismatched.length
          ? "capability_missing"
          : undefined
        : check.code,
      capabilities: check.capabilities,
      declared_not_supported: mismatched,
    }
  } catch (e) {
    if (e instanceof PipelineNotWiredError) throw e
    return {
      ok: false,
      code: errorCode(e),
      capabilities: null,
      declared_not_supported: [],
    }
  } finally {
    clearTimeout(t)
  }
}
