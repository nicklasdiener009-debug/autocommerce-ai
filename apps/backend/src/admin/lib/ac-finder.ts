import type { RunRow } from "./ac-launch"

/** One row of GET /admin/ac/research/finder (see lib/research/finder.ts). */
export type FinderRow = {
  candidate_id: string
  link_id: string
  product_id: string
  title: string | null
  supplier_id: string
  status: "candidate" | "evaluated" | "disqualified" | "archived"
  lifecycle_state: number | null
  score: {
    total: number
    confidence: string
    computed_at: string
    disqualifiers: string[]
  } | null
  cost_minor: { min: string; max: string } | null
  price_minor: { min: string; max: string } | null
  margin_bp: number | null
  margin_note: string | null
}

/** Scores are 0..10000; shown as 0..100 with one decimal. */
export const scoreToPoints = (total: number): string => (total / 100).toFixed(1)

/** Latest validation run of each link (runs come newest first or any order). */
export function latestRunByLink(runs: RunRow[]): Map<string, RunRow> {
  const out = new Map<string, RunRow>()
  for (const r of runs) {
    const cur = out.get(r.link_id)
    if (!cur || r.started_at > cur.started_at) out.set(r.link_id, r)
  }
  return out
}

/**
 * Validation can be requested only for a candidate that research did not
 * disqualify and that has a score. The route behind it still decides (margin
 * floor, content gate, approvals): this only avoids pointless requests.
 */
export const canSendToValidation = (r: FinderRow): boolean =>
  r.status !== "disqualified" && r.score !== null

/** "4.00" or "4.00 - 9.00" in EUR from integer cents (null: no value). */
export function minorRange(
  v: { min: string; max: string } | null,
  fmt: (minor: number) => string
): string | null {
  if (!v) return null
  return v.min === v.max
    ? fmt(Number(v.min))
    : `${fmt(Number(v.min))} - ${fmt(Number(v.max))}`
}
