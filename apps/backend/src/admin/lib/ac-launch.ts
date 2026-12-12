/**
 * Pure rules of the launch screen (AG-007-23): turns the store's validation
 * runs, launch packages and publication events into one row per product,
 * and failed answers into readable lines. The backend still decides every
 * step; nothing here approves, prices or publishes.
 */
import { gateLines, type Translate } from "./ac-content-gate"

export type RunRow = {
  id: string
  link_id: string
  product_id: string
  store_id: string | null
  effective_status: string
  finished_at: string | null
  started_at: string
}

export type PackagePriceRow = {
  variant_id: string
  market: string
  amount: string
  currency: string
  margin_bp: number
}

export type ReadinessRow = {
  check_id: string
  status: "ready" | "not_ready" | "unknown"
  reason: string | null
}

export type PackageRow = {
  id: string
  link_id: string
  product_id: string
  store_id: string
  validation_run_id: string
  prices: PackagePriceRow[]
  readiness: ReadinessRow[]
  created_at: string
}

export type EventRow = {
  id: string
  link_id: string
  product_id: string
  store_id: string
  kind: "publish" | "unpublish" | "rollback"
  status: "pending" | "applied" | "failed"
  after: { store: { linked: boolean } } | null
  created_at: string
}

export type ApprovalRow = {
  id: string
  decision: string
  created_at?: string
}

export type CandidateRow = {
  link_id: string
  product_id: string
  lifecycle_state: number
}

export type LaunchRow = {
  link_id: string
  product_id: string
  run: RunRow | null
  pkg: PackageRow | null
  event: EventRow | null
  /** Live in this store by the latest applied publication event. */
  live: boolean
  /** A publication event that has not finished. */
  pending: boolean
  activity: string
}

const PASSING = ["passed", "passed_with_warnings"]

/** First (newest) item per link; the lists arrive newest first. */
function newestByLink<T extends { link_id: string }>(list: T[]) {
  const out = new Map<string, T>()
  for (const x of list) if (!out.has(x.link_id)) out.set(x.link_id, x)
  return out
}

export function deriveRows(
  runs: RunRow[],
  packages: PackageRow[],
  events: EventRow[],
  candidates: CandidateRow[] = []
): LaunchRow[] {
  const r = newestByLink(runs.filter((x) => x.finished_at !== null))
  const p = newestByLink(packages)
  const e = newestByLink(events)
  const applied = newestByLink(events.filter((x) => x.status === "applied"))
  const cand = new Map(candidates.map((c) => [c.link_id, c]))
  const ids = new Set([...r.keys(), ...p.keys(), ...e.keys(), ...cand.keys()])
  const rows: LaunchRow[] = [...ids].map((link_id) => {
    const run = r.get(link_id) ?? null
    const pkg = p.get(link_id) ?? null
    const event = e.get(link_id) ?? null
    const last = applied.get(link_id)
    return {
      link_id,
      product_id:
        pkg?.product_id ??
        run?.product_id ??
        event?.product_id ??
        cand.get(link_id)?.product_id ??
        "",
      run,
      pkg,
      event,
      live: last?.after?.store?.linked === true,
      pending: e.get(link_id)?.status === "pending",
      activity:
        [run?.finished_at, pkg?.created_at, event?.created_at]
          .filter((x): x is string => typeof x === "string")
          .sort()
          .pop() ?? "",
    }
  })
  return rows.sort((a, b) => (a.activity < b.activity ? 1 : -1))
}

export const runPasses = (run: RunRow | null): boolean =>
  !!run && PASSING.includes(run.effective_status)

/** The package belongs to the latest finished run (an older one is stale). */
export const packageIsCurrent = (row: LaunchRow): boolean =>
  !!row.pkg && !!row.run && row.pkg.validation_run_id === row.run.id

export function readinessGaps(pkg: PackageRow | null): ReadinessRow[] {
  return (pkg?.readiness ?? []).filter((c) => c.status !== "ready")
}

/** Lowest margin of the package prices, in basis points; null without prices. */
export function minMarginBp(pkg: PackageRow | null): number | null {
  const m = (pkg?.prices ?? []).map((x) => x.margin_bp)
  return m.length ? Math.min(...m) : null
}

export type ApprovalState = "approved" | "pending" | "none"

/** Newest decision wins; rejected, expired or cancelled count as none. */
export function approvalState(list: ApprovalRow[]): {
  state: ApprovalState
  id: string | null
} {
  const approved = list.find((a) => a.decision === "approved")
  if (approved) return { state: "approved", id: approved.id }
  const pending = list.find((a) => a.decision === "pending")
  if (pending) return { state: "pending", id: pending.id }
  return { state: "none", id: null }
}

export type NextStep =
  | "pending"
  | "live"
  | "validate"
  | "build_package"
  | "fix_readiness"
  | "approve_and_publish"

/** One word for the row's next step (what the page highlights). */
export function nextStep(row: LaunchRow): NextStep {
  if (row.pending) return "pending"
  if (row.live) return "live"
  if (!runPasses(row.run)) return "validate"
  if (!packageIsCurrent(row)) return "build_package"
  if (readinessGaps(row.pkg).length) return "fix_readiness"
  return "approve_and_publish"
}

/** Translation or, for a code with no text yet, the code itself. */
function lineOf(t: Translate, key: string, fallback: string, vars = {}) {
  const text = t(key, vars)
  return text === key || text === "" ? fallback : text
}

type FailBody = { code?: unknown; reasons?: unknown; readiness?: unknown }

/**
 * Readable lines for a refused action: content gate reasons (via the AG-007-22
 * helper), not-ready checks and ineligibility reasons. Empty when the answer
 * carries none of them, so the caller shows the generic error text.
 */
export function failureLines(
  code: string | undefined,
  body: Record<string, unknown> | undefined,
  t: Translate
): string[] {
  if (!body) return []
  const b = body as FailBody
  if (code === "content_gate_failed" || code === "content_gate_unavailable")
    return gateLines({ code, reasons: b.reasons }, t)
  const lines: string[] = []
  if (Array.isArray(b.readiness))
    for (const c of b.readiness as Partial<ReadinessRow>[])
      if (c && c.status !== "ready" && typeof c.check_id === "string")
        lines.push(
          lineOf(
            t,
            `acControl.launch.readiness.${c.check_id}`,
            `${c.check_id}: ${c.reason ?? ""}`,
            { reason: String(c.reason ?? "") }
          )
        )
  if (Array.isArray(b.reasons))
    for (const r of b.reasons)
      if (typeof r === "string")
        lines.push(lineOf(t, `acControl.launch.ineligible.${r}`, r))
  return lines
}
