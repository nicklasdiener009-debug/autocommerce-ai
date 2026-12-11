import type { Component, Disqualifier, MissingInput, SourceRef } from "./types"
import { SAFETY_NOT_CHECKED } from "./score"

/**
 * Research report builder (product-lifecycle.md section 5.2, "Reports").
 * Pure: a ranked list of the latest scores with every value printed next to
 * its evidence class, the missing inputs and the disqualifiers. It is a
 * research aid, never a demand forecast.
 */

export const REPORT_FORMAT = "autocommerce.research-report.v1"
export const REPORT_LABEL = "research score, not a demand forecast"

export type ReportScore = {
  id: string
  candidate_id: string
  scoring_version: string
  total: number
  confidence: string
  components: Component[]
  missing: MissingInput[]
  disqualifiers: Disqualifier[]
  computed_at: string
}

export type ReportCandidate = {
  id: string
  link_id: string
  product_id: string
  supplier_id: string
  status: string
  duplicate_of: string | null
}

export type ReportRow = {
  rank: number | null
  candidate_id: string
  link_id: string
  product_id: string
  supplier_id: string
  duplicate_of: string | null
  score_id: string
  scoring_version: string
  computed_at: string
  total: { value: number; evidence: "estimated"; label: string }
  confidence: string
  components: {
    id: string
    weight: number
    value: number | null
    evidence: string
    reason: string
    formula_id?: string
    source_ref?: string
    sources?: SourceRef[]
    assumption_ids?: string[]
  }[]
  missing: MissingInput[]
  disqualifiers: Disqualifier[]
  safety_legal_ip: { value: "not checked"; evidence: "unknown" }
}

export type ReportBody = {
  format: typeof REPORT_FORMAT
  label: typeof REPORT_LABEL
  generated_at: string
  scoring_versions: string[]
  notes: string[]
  ranked: ReportRow[]
  disqualified: ReportRow[]
  not_scored: { candidate_id: string; link_id: string; reason: string }[]
}

function row(
  c: ReportCandidate,
  s: ReportScore,
  rank: number | null
): ReportRow {
  return {
    rank,
    candidate_id: c.id,
    link_id: c.link_id,
    product_id: c.product_id,
    supplier_id: c.supplier_id,
    duplicate_of: c.duplicate_of,
    score_id: s.id,
    scoring_version: s.scoring_version,
    computed_at: s.computed_at,
    total: { value: s.total, evidence: "estimated", label: REPORT_LABEL },
    confidence: s.confidence,
    components: s.components.map((x) => ({
      id: x.id,
      weight: x.weight,
      value: x.value,
      evidence: x.evidence,
      reason: x.reason,
      ...(x.formula_id ? { formula_id: x.formula_id } : {}),
      ...(x.source_ref ? { source_ref: x.source_ref } : {}),
      ...(x.sources?.length
        ? { sources: x.sources.map((r) => ({ ...r })) }
        : {}),
      ...(x.assumption_ids?.length
        ? { assumption_ids: [...x.assumption_ids] }
        : {}),
    })),
    missing: s.missing,
    disqualifiers: s.disqualifiers,
    safety_legal_ip: { value: "not checked", evidence: "unknown" },
  }
}

/**
 * `latest` maps candidate id to its latest score (by computed_at). Ranking:
 * total descending, then candidate id (deterministic ties).
 */
export function buildReport(input: {
  candidates: ReportCandidate[]
  latest: Map<string, ReportScore>
  now: Date
}): ReportBody {
  const scored: [ReportCandidate, ReportScore][] = []
  const disq: [ReportCandidate, ReportScore][] = []
  const notScored: ReportBody["not_scored"] = []
  for (const c of [...input.candidates].sort((a, b) =>
    a.id.localeCompare(b.id)
  )) {
    const s = input.latest.get(c.id)
    if (!s) {
      notScored.push({
        candidate_id: c.id,
        link_id: c.link_id,
        reason: "no_score_yet",
      })
    } else if (s.disqualifiers.length) {
      disq.push([c, s])
    } else {
      scored.push([c, s])
    }
  }
  scored.sort(([a, x], [b, y]) => y.total - x.total || a.id.localeCompare(b.id))
  const versions = [
    ...new Set([...scored, ...disq].map(([, s]) => s.scoring_version)),
  ].sort()
  return {
    format: REPORT_FORMAT,
    label: REPORT_LABEL,
    generated_at: input.now.toISOString(),
    scoring_versions: versions,
    notes: [
      `All totals are a ${REPORT_LABEL}.`,
      "Demand, competition and conversion are unknown (no approved source).",
      `${SAFETY_NOT_CHECKED} for every product.`,
      "Unknown components count 0 and their weight is shown as missing, never redistributed.",
    ],
    ranked: scored.map(([c, s], i) => row(c, s, i + 1)),
    disqualified: disq.map(([c, s]) => row(c, s, null)),
    not_scored: notScored,
  }
}

const pct = (bp: number | null) =>
  bp === null ? "unknown" : `${(bp / 100).toFixed(2)}%`

/** Plain text rendering: each value followed by its evidence class. */
export function renderReportText(body: ReportBody): string {
  const out: string[] = [
    `Research report (${body.label})`,
    `Generated ${body.generated_at}; rules ${body.scoring_versions.join(", ") || "none"}`,
    ...body.notes.map((n) => `- ${n}`),
    "",
  ]
  const block = (r: ReportRow) => {
    out.push(
      `${r.rank === null ? "-" : `#${r.rank}`} ${r.product_id} (candidate ${r.candidate_id}, supplier ${r.supplier_id})`,
      `  total: ${pct(r.total.value)} [estimated] - ${REPORT_LABEL}; confidence ${r.confidence}`
    )
    for (const c of r.components) {
      out.push(
        `  ${c.id} (weight ${c.weight} bp): ${pct(c.value)} [${c.evidence}]${c.formula_id ? ` formula ${c.formula_id}` : ""} - ${c.reason}${c.source_ref ? ` (source ${c.source_ref}${c.sources && c.sources.length > 1 ? ` +${c.sources.length - 1} more` : ""})` : ""}`
      )
    }
    out.push(
      `  missing: ${r.missing.map((m) => `${m.input} (${m.weight} bp, ${m.reason})`).join("; ")}`,
      `  ${SAFETY_NOT_CHECKED} [unknown]`
    )
    for (const d of r.disqualifiers)
      out.push(`  disqualified: ${d.code} - ${d.detail}`)
  }
  out.push(`Ranked (${body.ranked.length})`)
  body.ranked.forEach(block)
  out.push("", `Disqualified (${body.disqualified.length})`)
  body.disqualified.forEach(block)
  out.push("", `Not scored (${body.not_scored.length})`)
  for (const n of body.not_scored)
    out.push(`  ${n.candidate_id} (${n.link_id}): ${n.reason}`)
  return out.join("\n")
}
