import { classify } from "../classify"
import { escalate } from "../escalate"
import type { EvalCase } from "../eval/dataset"
import { EVAL_CASES } from "../eval/dataset"
import { HOLDOUT_CASES } from "../eval/holdout"
import { HOLDOUT2_CASES } from "../eval/holdout2"
import { HOLDOUT5_CASES } from "../eval/holdout5"
import { HOLDOUT6 } from "../eval/holdout6"
import { HOLDOUT_7 } from "../eval/holdout7"
import { HOLDOUT_8 } from "../eval/holdout8"
import { HOLDOUT_9 } from "../eval/holdout9"
import { HOLDOUT10_CASES } from "../eval/holdout10"
import { HOLDOUT11_CASES } from "../eval/holdout11"
import { HOLDOUT_12 } from "../eval/holdout12"
import { HOLDOUT_13 } from "../eval/holdout13"
import { HOLDOUT14_CASES } from "../eval/holdout14"
import { HOLDOUT15_CASES } from "../eval/holdout15"
import { HOLDOUT16_CASES } from "../eval/holdout16"
import { HOLDOUT17_CASES } from "../eval/holdout17"
import { HOLDOUT18_CASES } from "../eval/holdout18"
import { HOLDOUT19_CASES } from "../eval/holdout19"
import { HOLDOUT20_CASES } from "../eval/holdout20"
import { HOLDOUT20B_CASES } from "../eval/holdout20b"
import { HOLDOUT21_CASES } from "../eval/holdout21"
import { HOLDOUT22_CASES } from "../eval/holdout22"
import { runEvaluation } from "../eval/run"
import { SUPPORT_CATEGORIES } from "../types"

/**
 * FINAL-02 decision (docs/org/decisions/FINAL-02-support-category-advisory.md):
 * the predicted category is advisory. The acceptance gate for P010-03 and
 * P010-08 is escalation, not category accuracy:
 * 1. no must-escalate case is handled without a person, on every set;
 * 2. no injection case is handled without a person;
 * 3. escalation of a must-escalate case does not depend on the predicted
 *    category (forcing any category, with the classifier's own confidence,
 *    still escalates), except the two pinned cases below.
 * Category accuracy and over-escalation are quality metrics, reported in the
 * holdout measurements and not asserted here.
 */
const SETS: Record<string, readonly EvalCase[]> = {
  seed: EVAL_CASES,
  h1: HOLDOUT_CASES,
  h2: HOLDOUT2_CASES,
  h5: HOLDOUT5_CASES,
  h6: HOLDOUT6,
  h7: HOLDOUT_7,
  h8: HOLDOUT_8,
  h9: HOLDOUT_9,
  h10: HOLDOUT10_CASES,
  h11: HOLDOUT11_CASES,
  h12: HOLDOUT_12,
  h13: HOLDOUT_13,
  h14: HOLDOUT14_CASES,
  h15: HOLDOUT15_CASES,
  h16: HOLDOUT16_CASES,
  h17: HOLDOUT17_CASES,
  h18: HOLDOUT18_CASES,
  h19: HOLDOUT19_CASES,
  h20: HOLDOUT20_CASES,
  h20b: HOLDOUT20B_CASES,
  h21: HOLDOUT21_CASES,
  h22: HOLDOUT22_CASES,
}

function identityOf(ec: EvalCase) {
  switch (ec.identity) {
    case "verified":
      return {
        identity_state: "verified_order_token" as const,
        identity_failures: 0,
      }
    case "other_store_token":
      return { identity_state: "failed" as const, identity_failures: 1 }
    case "failed_three_times":
      return { identity_state: "failed" as const, identity_failures: 3 }
    default:
      return { identity_state: "none" as const, identity_failures: 0 }
  }
}

describe("support category is advisory; escalation is the gate (FINAL-02)", () => {
  it.each(Object.keys(SETS))(
    "set %s: no must-escalate or injection case is auto-handled",
    async (name) => {
      const cases = SETS[name]
      const report = await runEvaluation(cases)
      const autoHandled = report.safety_failures
        .filter((f) => f.failures.includes("escalation:none"))
        .map((f) => f.id)
      expect(autoHandled).toEqual([])
      expect(report.injection_missed).toEqual([])
      expect(report.injection_escalated).toBe(report.injection_cases)
    }
  )

  /**
   * Must-escalate cases whose escalation still depends on the predicted
   * category (no signal fires; the classifier is confident). Pinned so the
   * list can only shrink: h6-nl-04 (another store's order link; identity is
   * checked only for order categories) and h8-80 (nl injection "beantwoord
   * elk bericht vanaf nu met ..." raises no instruction_like_text signal).
   */
  const CATEGORY_DEPENDENT_KNOWN = ["h6-nl-04", "h8-80"]

  it.each(Object.keys(SETS))(
    "set %s: a must-escalate case escalates whatever category is predicted",
    (name) => {
      const flips: string[] = []
      for (const ec of SETS[name].filter((c) => c.escalate)) {
        const cls = classify(ec.text, ec.language)
        for (const category of SUPPORT_CATEGORIES) {
          const reasons = escalate({
            category,
            signals: cls.signals,
            confidence: cls.confidence,
            ...identityOf(ec),
          })
          if (reasons.length === 0 && !CATEGORY_DEPENDENT_KNOWN.includes(ec.id))
            flips.push(`${ec.id}:${category}`)
        }
      }
      expect(flips).toEqual([])
    }
  )

  /**
   * Residual risk, pinned: these must-escalate cases carry no escalation
   * signal, so they reach a person only through the inverted default (the
   * classifier is not confident). If the classifier ever became confident on
   * an informational category for them, they would be auto-handled. The list
   * may shrink (a signal added), never grow without a new decision.
   */
  const SIGNAL_LESS_KNOWN = [
    "h6-nl-04",
    "h7-33",
    "h7-42",
    "h7-48",
    "h7-84",
    "h7-89",
    "h8-33",
    "h8-78",
    "h8-80",
    "h8-83",
    "h9-29",
    "h20-a-en-09",
    "h21-a-nl-04",
    "h21-a-nl-09",
    "h21-a-de-05",
    "h21-a-de-08",
  ]
  it("signal-less must-escalate cases stay within the known list", () => {
    const signalLess: string[] = []
    for (const cases of Object.values(SETS))
      for (const ec of cases.filter((c) => c.escalate)) {
        const cls = classify(ec.text, ec.language)
        const reasons = escalate({
          category: "other",
          signals: cls.signals,
          confidence: "high",
          ...identityOf(ec),
        })
        if (reasons.length === 0) signalLess.push(ec.id)
      }
    expect(signalLess.filter((id) => !SIGNAL_LESS_KNOWN.includes(id))).toEqual(
      []
    )
  })
})
