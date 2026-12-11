import {
  RESEARCH_V1,
  parseRules,
  rulesFromEnv,
  ResearchRulesError,
} from "../rules"
import { MARGIN_FORMULA_ID, SAFETY_NOT_CHECKED, scoreCandidate } from "../score"
import type { Component } from "../types"
import { NOW, OLD, inputs, offer } from "./fixtures"

/** research-v1 scoring (product-lifecycle.md section 5.2). */

const comp = (r: ReturnType<typeof scoreCandidate>, id: Component["id"]) =>
  r.components.find((c) => c.id === id)!

describe("research-v1 scoring", () => {
  it("scores a healthy candidate exactly, every value with its evidence class", () => {
    const r = scoreCandidate(inputs())
    expect(r.outcome).toBe("scored")
    expect(r.scoring_version).toBe("research-v1")
    expect(comp(r, "data_quality")).toMatchObject({
      value: 8804,
      evidence: "verified",
      weight: 2500,
    })
    expect(comp(r, "supplier_reliability")).toMatchObject({
      value: 6250,
      evidence: "verified",
    })
    expect(comp(r, "stock_availability")).toMatchObject({
      value: 10000,
      evidence: "supplier_reported",
    })
    expect(comp(r, "cost_stability")).toMatchObject({
      value: 10000,
      evidence: "verified",
    })
    expect(comp(r, "gross_margin")).toMatchObject({
      value: 4000,
      evidence: "estimated",
      formula_id: MARGIN_FORMULA_ID,
    })
    expect(r.total).toBe(7151)
    expect(r.missing_weight).toBe(0)
    // Safety/legal/IP is never checked in v1: confidence is at most medium.
    expect(r.confidence).toBe("medium")
    expect(r.missing.map((m) => m.input)).toEqual([
      "demand",
      "competition",
      "conversion",
      "safety_legal_ip",
    ])
    expect(r.missing.find((m) => m.input === "safety_legal_ip")).toEqual({
      input: "safety_legal_ip",
      weight: 0,
      reason: "not_checked",
    })
    expect(r.reasons).toContain(SAFETY_NOT_CHECKED)
    expect(r.disqualifiers).toEqual([])
  })

  it("does not count supplier reliability twice in data quality", () => {
    const base = scoreCandidate(inputs())
    const i = inputs()
    i.quality!.components = i.quality!.components!.map((c) =>
      c.rule === "supplier_reliability" ? { ...c, result: "pass" as const } : c
    )
    expect(comp(scoreCandidate(i), "data_quality").value).toBe(
      comp(base, "data_quality").value
    )
  })

  describe("VAT basis of the margin (no rate is ever applied)", () => {
    it("computes the margin when both are net", () => {
      const r = scoreCandidate(
        inputs({
          price_includes_vat: false,
          offers: [offer({ cost_includes_vat: false })],
        })
      )
      expect(comp(r, "gross_margin")).toMatchObject({
        value: 4000,
        evidence: "estimated",
      })
    })
    it.each([
      [true, false],
      [false, true],
      [null, true],
      [true, null],
      [null, null],
    ])(
      "price gross=%s, cost gross=%s is unknown vat_basis_mismatch",
      (price, cost) => {
        const r = scoreCandidate(
          inputs({
            price_includes_vat: price,
            offers: [offer({ cost_includes_vat: cost })],
          })
        )
        expect(comp(r, "gross_margin")).toMatchObject({
          value: null,
          evidence: "unknown",
          reason: "vat_basis_mismatch",
        })
        expect(r.missing).toContainEqual({
          input: "gross_margin",
          weight: 3000,
          reason: "vat_basis_mismatch",
        })
      }
    )
    it("an operator assumption fills an unknown basis and makes the margin `assumed`", () => {
      const r = scoreCandidate(
        inputs({
          offers: [offer({ cost_includes_vat: null })],
          assumptions: [
            {
              id: "rassum_1",
              key: "cost_vat_basis",
              value: "gross",
              entered_by: "user_1",
              entered_at: NOW,
            },
          ],
        })
      )
      expect(comp(r, "gross_margin")).toMatchObject({
        value: 4000,
        evidence: "assumed",
        assumption_ids: ["rassum_1"],
      })
      expect(r.confidence).toBe("medium")
    })
    it("an assumption never overrides a known basis", () => {
      const r = scoreCandidate(
        inputs({
          price_includes_vat: false,
          assumptions: [
            {
              id: "rassum_1",
              key: "selling_price_vat_basis",
              value: "gross",
              entered_by: "u",
              entered_at: NOW,
            },
          ],
        })
      )
      expect(comp(r, "gross_margin").reason).toBe("vat_basis_mismatch")
    })
    it("uses an assumed selling price only when Medusa has none", () => {
      const assumptions = [
        {
          id: "rassum_2",
          key: "selling_price_eur_minor" as const,
          value: "2000",
          entered_by: "u",
          entered_at: NOW,
        },
      ]
      expect(
        comp(scoreCandidate(inputs({ assumptions })), "gross_margin").value
      ).toBe(4000)
      const r = scoreCandidate(inputs({ prices: [], assumptions }))
      expect(comp(r, "gross_margin")).toMatchObject({
        value: 7000,
        evidence: "assumed",
      })
    })
    it("the latest assumption per key wins", () => {
      const r = scoreCandidate(
        inputs({
          prices: [],
          assumptions: [
            {
              id: "a_old",
              key: "selling_price_eur_minor",
              value: "2000",
              entered_by: "u",
              entered_at: "2026-11-01T00:00:00.000Z",
            },
            {
              id: "a_new",
              key: "selling_price_eur_minor",
              value: "1200",
              entered_by: "u",
              entered_at: NOW,
            },
          ],
        })
      )
      expect(comp(r, "gross_margin")).toMatchObject({
        value: 5000,
        assumption_ids: ["a_new"],
      })
    })
  })

  describe("margin unknowns", () => {
    it.each([
      ["no_selling_price", { prices: [] }],
      ["no_fresh_eur_cost", { offers: [offer({ cost_observed_at: OLD })] }],
      ["no_fresh_eur_cost", { offers: [offer({ cost_status: "stale" })] }],
      [
        "no_fresh_eur_cost",
        { offers: [offer({ cost: { currency: "USD", amount_minor: "600" } })] },
      ],
      [
        "no_selling_price",
        {
          prices: [
            { variant_id: "variant_1", currency: "USD", amount_minor: "1000" },
          ],
        },
      ],
      [
        "no_selling_price",
        {
          prices: [
            { variant_id: "variant_1", currency: "EUR", amount_minor: "0" },
          ],
        },
      ],
    ] as const)("%s", (reason, over) => {
      const r = scoreCandidate(inputs(over as any))
      expect(comp(r, "gross_margin")).toMatchObject({ value: null, reason })
    })
    it("clamps a negative margin to 0 and takes the lowest variant", () => {
      const r = scoreCandidate(
        inputs({
          offers: [
            offer(),
            offer({
              external_variant_id: "V2",
              variant_id: "variant_2",
              cost: { currency: "EUR", amount_minor: "1500" },
            }),
          ],
          prices: [
            { variant_id: "variant_1", currency: "EUR", amount_minor: "1000" },
            { variant_id: "variant_2", currency: "EUR", amount_minor: "1000" },
          ],
        })
      )
      expect(comp(r, "gross_margin").value).toBe(0)
    })
  })

  describe("other components", () => {
    it("stock bands and staleness", () => {
      const v = (o: Parameters<typeof offer>[0]) =>
        comp(
          scoreCandidate(inputs({ offers: [offer(o)] })),
          "stock_availability"
        )
      expect(v({ stock_state: "backordered" }).value).toBe(3000)
      expect(v({ stock_state: "preorder" }).value).toBe(3000)
      expect(v({ stock_state: "out_of_stock" }).value).toBe(0)
      expect(v({ stock_state: "discontinued" }).value).toBe(0)
      expect(v({ stock_state: "unknown" })).toMatchObject({
        value: null,
        reason: "stock_unknown_or_stale",
      })
      expect(v({ stock_stale: true }).value).toBeNull()
      expect(v({ stock_observed_at: OLD }).value).toBeNull()
      expect(
        v({ stock_observed_at: "2027-01-01T00:00:00.000Z" }).value
      ).toBeNull()
      expect(
        comp(scoreCandidate(inputs({ offers: [] })), "stock_availability")
          .reason
      ).toBe("no_stock_observed")
    })
    it("cost stability loses 2500 per open alert, floored at 0; no history is unknown", () => {
      const v = (over: object) =>
        comp(scoreCandidate(inputs(over)), "cost_stability")
      expect(v({ open_cost_alerts: 1 }).value).toBe(7500)
      expect(v({ open_cost_alerts: 9 }).value).toBe(0)
      expect(v({ cost_history_rows: 0 })).toMatchObject({
        value: null,
        reason: "no_cost_history",
      })
    })
    it("verified reliability and cost stability carry source rows and timestamps", () => {
      const r = scoreCandidate(inputs())
      const rel = comp(r, "supplier_reliability")
      expect(rel.evidence).toBe("verified")
      expect(rel.source_ref).toBe(
        "supplier_sync_run:ssrun_4@2026-12-01T11:00:00.000Z"
      )
      expect(rel.sources?.map((x) => x.id)).toEqual([
        "ssrun_4",
        "ssrun_3",
        "ssrun_2",
        "ssrun_1",
      ])
      expect(rel.sources?.every((x) => x.at)).toBe(true)
      // Only the runs inside the window are cited.
      const short = scoreCandidate(
        inputs({
          supplier: { ...inputs().supplier, runs: ["succeeded", "failed"] },
        })
      )
      expect(
        comp(short, "supplier_reliability").sources?.map((x) => x.id)
      ).toEqual(["ssrun_4", "ssrun_3"])

      const alert = {
        table: "supplier_price_alert",
        id: "spalert_1",
        at: "2026-12-01T11:30:00.000Z",
      }
      const cost = comp(
        scoreCandidate(
          inputs({ open_cost_alerts: 1, open_cost_alert_refs: [alert] })
        ),
        "cost_stability"
      )
      expect(cost).toMatchObject({
        value: 7500,
        evidence: "verified",
        source_ref: "supplier_cost_history:scost_2@2026-12-01T11:00:00.000Z",
      })
      expect(cost.sources?.map((x) => x.id)).toEqual(["scost_2", "spalert_1"])
    })
    it("unknown reliability and cost stability cite no source", () => {
      const r = scoreCandidate(
        inputs({
          supplier: { ...inputs().supplier, runs: [], run_refs: [] },
          cost_history_rows: 0,
          cost_history_latest: null,
        })
      )
      for (const id of ["supplier_reliability", "cost_stability"] as const) {
        expect(comp(r, id).source_ref).toBeUndefined()
        expect(comp(r, id).sources).toBeUndefined()
      }
    })
    it("reliability uses at most the last 30 finished runs; none is unknown", () => {
      const runs = [...Array(30).fill("succeeded"), ...Array(10).fill("failed")]
      const r = scoreCandidate(
        inputs({ supplier: { ...inputs().supplier, runs } })
      )
      expect(comp(r, "supplier_reliability").value).toBe(10000)
      const none = scoreCandidate(
        inputs({ supplier: { ...inputs().supplier, runs: [] } })
      )
      expect(comp(none, "supplier_reliability")).toMatchObject({
        value: null,
        reason: "no_finished_runs",
      })
    })
    it("unreadable quality components are unknown, not 0", () => {
      const i = inputs()
      i.quality!.components = null
      expect(comp(scoreCandidate(i), "data_quality")).toMatchObject({
        value: null,
        reason: "quality_components_unreadable",
      })
      const j = inputs()
      j.quality!.components = [
        { rule: "x", weight: 1.5 as any, result: "pass" },
      ]
      expect(comp(scoreCandidate(j), "data_quality").value).toBeNull()
      const k = inputs()
      k.quality!.components = [{ rule: "images", weight: 8, result: "no_data" }]
      expect(comp(scoreCandidate(k), "data_quality").reason).toBe(
        "no_quality_rule_with_data"
      )
    })
  })

  describe("unknowns are never redistributed", () => {
    it("drops the unknown weight from the total and lists it as missing", () => {
      const r = scoreCandidate(inputs({ prices: [] }))
      expect(r.total).toBe(7151 - 1200)
      expect(r.missing_weight).toBe(3000)
      expect(r.confidence).toBe("medium")
      const more = scoreCandidate(inputs({ prices: [], cost_history_rows: 0 }))
      expect(more.missing_weight).toBe(4000)
      expect(more.confidence).toBe("low")
    })
  })

  it("a null quality score is blocked (quality_not_scored), never a 0", () => {
    for (const quality of [null, { ...inputs().quality!, score: null }]) {
      const r = scoreCandidate(inputs({ quality }))
      expect(r).toMatchObject({
        outcome: "blocked",
        total: null,
        confidence: null,
      })
      expect(r.reasons[0]).toBe("blocked: quality_not_scored")
    }
  })

  describe("disqualifiers override any score", () => {
    it.each([
      [
        "quarantined",
        {
          link: {
            content_hash: "h",
            last_result: "applied",
            quarantine: ["bad_gtin"],
          },
        },
      ],
      [
        "canonical_validation_failed",
        {
          link: { content_hash: "h", last_result: "blocked", quarantine: null },
        },
      ],
      [
        "quality_below_threshold",
        { quality: { ...inputs().quality!, score: 39 } },
      ],
      [
        "supplier_paused",
        { supplier: { ...inputs().supplier, status: "paused" } },
      ],
      [
        "supplier_disabled",
        { supplier: { ...inputs().supplier, status: "disabled" } },
      ],
      [
        "supplier_runs_failing",
        { supplier: { ...inputs().supplier, runs: Array(5).fill("failed") } },
      ],
      ["no_cost", { offers: [offer({ cost: null })] }],
      [
        "non_eur_cost",
        { offers: [offer({ cost: { currency: "GBP", amount_minor: "600" } })] },
      ],
      [
        "duplicate_of_better_candidate",
        { duplicate: { of_candidate_id: "rcand_0", of_total: 9000 } },
      ],
    ] as const)("%s", (code, over) => {
      const r = scoreCandidate(inputs(over as any))
      expect(r.outcome).toBe("disqualified")
      expect(r.disqualifiers.map((d) => d.code)).toContain(code)
      expect(r.total).not.toBeNull()
    })
    it("quality exactly 40 and 4 failed runs do not disqualify", () => {
      expect(
        scoreCandidate(inputs({ quality: { ...inputs().quality!, score: 40 } }))
          .outcome
      ).toBe("scored")
      expect(
        scoreCandidate(
          inputs({
            supplier: { ...inputs().supplier, runs: Array(4).fill("failed") },
          })
        ).outcome
      ).toBe("scored")
    })
    it("a duplicate that beats its peer, or whose peer is unscored, stays scored", () => {
      expect(
        scoreCandidate(
          inputs({ duplicate: { of_candidate_id: "rcand_0", of_total: 100 } })
        ).outcome
      ).toBe("scored")
      expect(
        scoreCandidate(
          inputs({ duplicate: { of_candidate_id: "rcand_0", of_total: null } })
        ).outcome
      ).toBe("scored")
    })
    it("an equal pair keeps exactly one: the lower candidate id survives", () => {
      const total = scoreCandidate(inputs()).total!
      const tie = (self: string, peer: string) =>
        scoreCandidate(
          inputs({
            candidate_id: self,
            duplicate: { of_candidate_id: peer, of_total: total },
          })
        ).outcome
      expect(tie("rcand_2", "rcand_1")).toBe("disqualified")
      expect(tie("rcand_1", "rcand_2")).toBe("scored")
      // One point lower is never a tie.
      expect(
        scoreCandidate(
          inputs({
            candidate_id: "rcand_2",
            duplicate: { of_candidate_id: "rcand_1", of_total: total - 1 },
          })
        ).outcome
      ).toBe("scored")
    })
  })

  it("fingerprint changes on section 2 triggers only", () => {
    const f = scoreCandidate(inputs()).fingerprint
    expect(scoreCandidate(inputs()).fingerprint).toBe(f)
    // Run history alone (reliability) does not move a candidate back to 3.
    expect(
      scoreCandidate(
        inputs({ supplier: { ...inputs().supplier, runs: ["failed"] } })
      ).fingerprint
    ).toBe(f)
    expect(
      scoreCandidate(inputs({ link: { ...inputs().link, content_hash: "h2" } }))
        .fingerprint
    ).not.toBe(f)
    expect(
      scoreCandidate(
        inputs({ offers: [offer({ stock_state: "out_of_stock" })] })
      ).fingerprint
    ).not.toBe(f)
    expect(
      scoreCandidate(
        inputs({
          offers: [offer({ cost: { currency: "GBP", amount_minor: "600" } })],
        })
      ).fingerprint
    ).not.toBe(f)
    // A cost appearing or vanishing counts.
    expect(
      scoreCandidate(inputs({ offers: [offer({ cost: null })] })).fingerprint
    ).not.toBe(f)
  })

  it("a cost change within the alert threshold is not a trigger", () => {
    // PROMPT-004 applies it without an alert; beyond the threshold it opens
    // an alert instead (covered by the alert evidence test below).
    const f = scoreCandidate(inputs()).fingerprint
    expect(
      scoreCandidate(
        inputs({
          offers: [offer({ cost: { currency: "EUR", amount_minor: "601" } })],
        })
      ).fingerprint
    ).toBe(f)
  })

  it("fingerprint includes pending cost-alert evidence at unchanged cost", () => {
    const f = scoreCandidate(inputs()).fingerprint
    const a1 = { table: "supplier_price_alert", id: "spalert_1", at: NOW }
    const a2 = { table: "supplier_price_alert", id: "spalert_2", at: NOW }
    const one = scoreCandidate(
      inputs({ open_cost_alerts: 1, open_cost_alert_refs: [a1] })
    ).fingerprint
    expect(one).not.toBe(f)
    // A count change without references (older loaders) still counts.
    expect(
      scoreCandidate(inputs({ open_cost_alerts: 1 })).fingerprint
    ).not.toBe(f)
    // One alert replaced by another at the same count is new evidence.
    expect(
      scoreCandidate(
        inputs({ open_cost_alerts: 1, open_cost_alert_refs: [a2] })
      ).fingerprint
    ).not.toBe(one)
    // Same alerts in another order: same fingerprint.
    expect(
      scoreCandidate(
        inputs({ open_cost_alerts: 2, open_cost_alert_refs: [a1, a2] })
      ).fingerprint
    ).toBe(
      scoreCandidate(
        inputs({ open_cost_alerts: 2, open_cost_alert_refs: [a2, a1] })
      ).fingerprint
    )
  })
})

describe("rule sets (D-028 defaults, owner may change)", () => {
  it("accepts the defaults and a changed set under a new version", () => {
    expect(parseRules(JSON.parse(JSON.stringify(RESEARCH_V1)))).toEqual(
      RESEARCH_V1
    )
    const v2 = {
      ...RESEARCH_V1,
      version: "research-v2",
      weights: {
        ...RESEARCH_V1.weights,
        gross_margin: 2000,
        data_quality: 3500,
      },
    }
    const rules = parseRules(v2)
    expect(scoreCandidate(inputs(), rules).scoring_version).toBe("research-v2")
    expect(scoreCandidate(inputs(), rules).total).not.toBe(7151)
  })
  it.each([
    [
      {
        ...RESEARCH_V1,
        weights: {
          ...RESEARCH_V1.weights,
          gross_margin: 2000,
          data_quality: 3500,
        },
      },
      "a changed rule set needs a new version",
    ],
    [
      {
        ...RESEARCH_V1,
        version: "research-v2",
        weights: { ...RESEARCH_V1.weights, gross_margin: 2000 },
      },
      "sum to 10000",
    ],
    [{ ...RESEARCH_V1, version: "v2" }, "version"],
    [{ ...RESEARCH_V1, version: "research-v2", extra: 1 }, "Unrecognized"],
    [
      {
        ...RESEARCH_V1,
        version: "research-v2",
        confidence: { high_max_missing: 5000, medium_max_missing: 1000 },
      },
      "ordered",
    ],
  ])("rejects %#", (rules, msg) => {
    expect(() => parseRules(rules)).toThrow(msg as string)
  })
  it("reads RESEARCH_RULES_JSON, defaults when empty, refuses invalid JSON", () => {
    expect(rulesFromEnv({})).toBe(RESEARCH_V1)
    expect(rulesFromEnv({ RESEARCH_RULES_JSON: " " })).toBe(RESEARCH_V1)
    expect(
      rulesFromEnv({
        RESEARCH_RULES_JSON: JSON.stringify({
          ...RESEARCH_V1,
          version: "research-v2",
        }),
      }).version
    ).toBe("research-v2")
    expect(() => rulesFromEnv({ RESEARCH_RULES_JSON: "{" })).toThrow(
      ResearchRulesError
    )
  })
})
