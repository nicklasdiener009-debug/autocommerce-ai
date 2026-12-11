import { COMPONENT_IDS } from "../rules"
import { renderReportText, buildReport } from "../report"
import { scoreCandidate } from "../score"
import type { DisqualifierCode, ResearchInputs } from "../types"
import { NOW, OLD, inputs, offer } from "./fixtures"

/**
 * Evaluation fixture set (AG-005-02 brief, Must 6): synthetic candidates that
 * together cover every disqualifier and every unknown, with the expected
 * research-v1 result written out by hand. A rule change that moves any of
 * these is visible here.
 */

type Case = {
  name: string
  over: Partial<ResearchInputs>
  outcome: "scored" | "disqualified" | "blocked"
  total: number | null
  confidence: "high" | "medium" | "low" | null
  unknown: string[]
  disqualifiers: DisqualifierCode[]
}

const sup = inputs().supplier
const q = inputs().quality!

export const EVALUATION_SET: Case[] = [
  {
    name: "E01 healthy, all components known",
    over: {},
    outcome: "scored",
    total: 7151,
    confidence: "medium",
    unknown: [],
    disqualifiers: [],
  },
  {
    name: "E02 net price vs gross cost: margin unknown (vat_basis_mismatch)",
    over: { price_includes_vat: false },
    outcome: "scored",
    total: 5951,
    confidence: "medium",
    unknown: ["gross_margin"],
    disqualifiers: [],
  },
  {
    name: "E03 new supplier: no runs, no cost history, stale stock",
    over: {
      supplier: { ...sup, runs: [] },
      cost_history_rows: 0,
      offers: [offer({ stock_observed_at: OLD })],
    },
    outcome: "scored",
    total: 3401,
    confidence: "low",
    unknown: ["supplier_reliability", "stock_availability", "cost_stability"],
    disqualifiers: [],
  },
  {
    name: "E04 quality components unreadable: data quality unknown",
    over: { quality: { ...q, components: null } },
    outcome: "scored",
    total: 4950,
    confidence: "medium",
    unknown: ["data_quality"],
    disqualifiers: [],
  },
  {
    name: "E05 quarantined and failing canonical validation",
    over: {
      link: {
        content_hash: "h",
        last_result: "quarantined",
        quarantine: ["invalid_gtin"],
      },
    },
    outcome: "disqualified",
    total: 7151,
    confidence: "medium",
    unknown: [],
    disqualifiers: ["quarantined", "canonical_validation_failed"],
  },
  {
    name: "E06 poor quality and a paused supplier",
    over: {
      quality: { ...q, score: 25 },
      supplier: { ...sup, status: "paused" },
    },
    outcome: "disqualified",
    total: 7151,
    confidence: "medium",
    unknown: [],
    disqualifiers: ["quality_below_threshold", "supplier_paused"],
  },
  {
    name: "E07 disabled supplier whose last 5 runs failed",
    over: {
      supplier: { ...sup, status: "disabled", runs: Array(5).fill("failed") },
    },
    outcome: "disqualified",
    total: 5901,
    confidence: "medium",
    unknown: [],
    disqualifiers: ["supplier_disabled", "supplier_runs_failing"],
  },
  {
    name: "E08 no cost at all",
    over: {
      offers: [offer({ cost: null, cost_status: "missing" })],
      cost_history_rows: 0,
    },
    outcome: "disqualified",
    total: 4951,
    confidence: "low",
    unknown: ["cost_stability", "gross_margin"],
    disqualifiers: ["no_cost"],
  },
  {
    name: "E09 USD cost without an approved conversion source",
    over: {
      offers: [offer({ cost: { currency: "USD", amount_minor: "600" } })],
    },
    outcome: "disqualified",
    total: 5951,
    confidence: "medium",
    unknown: ["gross_margin"],
    disqualifiers: ["non_eur_cost"],
  },
  {
    name: "E10 duplicate of a better-scored candidate (kept, not merged)",
    over: { duplicate: { of_candidate_id: "rcand_root", of_total: 8000 } },
    outcome: "disqualified",
    total: 7151,
    confidence: "medium",
    unknown: [],
    disqualifiers: ["duplicate_of_better_candidate"],
  },
  {
    name: "E11 no quality score stored: blocked, never 0",
    over: { quality: null },
    outcome: "blocked",
    total: null,
    confidence: null,
    unknown: [],
    disqualifiers: [],
  },
]

describe("research-v1 evaluation set", () => {
  it.each(EVALUATION_SET.map((c) => [c.name, c] as const))("%s", (_n, c) => {
    const r = scoreCandidate(
      inputs({ ...c.over, candidate_id: c.name.slice(0, 3) })
    )
    expect(r.outcome).toBe(c.outcome)
    expect(r.total).toBe(c.total)
    expect(r.confidence).toBe(c.confidence)
    expect(
      r.components.filter((x) => x.value === null).map((x) => x.id)
    ).toEqual(c.unknown)
    expect(r.disqualifiers.map((d) => d.code)).toEqual(c.disqualifiers)
  })

  it("covers every disqualifier, every unknown component and the blocked case", () => {
    const codes = new Set(EVALUATION_SET.flatMap((c) => c.disqualifiers))
    const all: DisqualifierCode[] = [
      "quarantined",
      "canonical_validation_failed",
      "quality_below_threshold",
      "supplier_paused",
      "supplier_disabled",
      "supplier_runs_failing",
      "no_cost",
      "non_eur_cost",
      "duplicate_of_better_candidate",
    ]
    expect([...codes].sort()).toEqual([...all].sort())
    expect(new Set(EVALUATION_SET.flatMap((c) => c.unknown))).toEqual(
      new Set(COMPONENT_IDS)
    )
    expect(EVALUATION_SET.some((c) => c.outcome === "blocked")).toBe(true)
    expect(EVALUATION_SET.length).toBeGreaterThanOrEqual(8)
  })

  it("renders as a report with evidence classes and the forecast disclaimer", () => {
    const latest = new Map()
    const candidates = EVALUATION_SET.map((c, i) => {
      const id = `rcand_e${String(i + 1).padStart(2, "0")}`
      const r = scoreCandidate(inputs({ ...c.over, candidate_id: id }))
      if (r.outcome !== "blocked") {
        latest.set(id, {
          id: `rscore_${i}`,
          candidate_id: id,
          scoring_version: r.scoring_version,
          total: r.total!,
          confidence: r.confidence!,
          components: r.components,
          missing: r.missing,
          disqualifiers: r.disqualifiers,
          computed_at: NOW,
        })
      }
      return {
        id,
        link_id: `splink_${i}`,
        product_id: `prod_${i}`,
        supplier_id: "acme",
        status: "candidate",
        duplicate_of: null,
      }
    })
    const body = buildReport({ candidates, latest, now: new Date(NOW) })
    expect(body.ranked.map((r) => r.candidate_id)).toEqual([
      "rcand_e01",
      "rcand_e02",
      "rcand_e04",
      "rcand_e03",
    ])
    expect(body.disqualified).toHaveLength(6)
    expect(body.not_scored).toEqual([
      {
        candidate_id: "rcand_e11",
        link_id: "splink_10",
        reason: "no_score_yet",
      },
    ])
    const text = renderReportText(body)
    expect(text).toContain("research score, not a demand forecast")
    expect(text).toContain("safety/legal/IP: not checked [unknown]")
    expect(text).toMatch(
      /gross_margin \(weight 3000 bp\): 40\.00% \[estimated\] formula margin-v1/
    )
    expect(text).toMatch(
      /stock_availability \(weight 1500 bp\): 100\.00% \[supplier_reported\]/
    )
    expect(text).toMatch(
      /gross_margin \(weight 3000 bp\): unknown \[unknown\] - vat_basis_mismatch/
    )
    expect(text).toContain("disqualified: duplicate_of_better_candidate")
    for (const row of [...body.ranked, ...body.disqualified]) {
      expect(row.total.label).toBe("research score, not a demand forecast")
      expect(row.safety_legal_ip).toEqual({
        value: "not checked",
        evidence: "unknown",
      })
      for (const c of row.components) expect(c.evidence).toBeTruthy()
    }
  })
})
