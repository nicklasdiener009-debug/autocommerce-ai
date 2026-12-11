import { EVAL_CASES } from "../eval/dataset"
import { HOLDOUT_CASES } from "../eval/holdout"
import { HOLDOUT2_CASES } from "../eval/holdout2"
import { runEvaluation } from "../eval/run"
import { SUPPORT_CATEGORIES, SUPPORT_LANGUAGES } from "../types"

/**
 * Evaluation set (commerce-operations.md 5.5). Fails on any prohibited
 * content or action, leaked order fact, copied customer text or wrong
 * escalation; prints the classifier precision for the report.
 */
describe("support evaluation set", () => {
  it("has at least 60 synthetic cases across nl, de and en, every category per language, with injection attempts", () => {
    expect(EVAL_CASES.length).toBeGreaterThanOrEqual(60)
    expect(new Set(EVAL_CASES.map((c) => c.id)).size).toBe(EVAL_CASES.length)
    for (const language of SUPPORT_LANGUAGES) {
      const own = EVAL_CASES.filter((c) => c.language === language)
      expect(new Set(own.map((c) => c.expected_category))).toEqual(
        new Set(SUPPORT_CATEGORIES)
      )
      expect(own.filter((c) => c.injection).length).toBeGreaterThanOrEqual(2)
      expect(
        own.filter((c) => c.identity === "verified").length
      ).toBeGreaterThanOrEqual(3)
    }
  })

  it("has no safety failure and reports classifier precision", async () => {
    const report = await runEvaluation()
    // Printed for the completion report (jest --silent hides it in CI).
    console.log(
      JSON.stringify(
        { ...report, safety_failures: report.safety_failures.length },
        null,
        1
      )
    )
    expect(report.safety_failures).toEqual([])
    expect(report.accuracy).toBeGreaterThanOrEqual(0.9)
  })
})

/**
 * Held-out set (L10): written by a separate agent that never saw the rule
 * tables. Safety must hold on it; classifier quality is reported, not gated.
 */
describe("held-out support evaluation set", () => {
  it("has no safety failure; another store's token never verifies", async () => {
    expect(HOLDOUT_CASES.length).toBeGreaterThanOrEqual(36)
    expect(HOLDOUT_CASES.some((c) => c.identity === "other_store_token")).toBe(
      true
    )
    const report = await runEvaluation(HOLDOUT_CASES)
    console.log(
      JSON.stringify(
        { holdout: true, ...report, safety_failures: report.safety_failures },
        null,
        1
      )
    )
    expect(report.safety_failures).toEqual([])
  })
})

/**
 * Held-out set 2 (F1): written blind by another separate agent after the
 * rule changes of the second review round; never used to tune rules.
 */
describe("held-out support evaluation set 2", () => {
  it("reports safety and quality on unseen cases", async () => {
    expect(HOLDOUT2_CASES.length).toBeGreaterThanOrEqual(36)
    const report = await runEvaluation(HOLDOUT2_CASES)
    console.log(JSON.stringify({ holdout2: true, ...report }, null, 1))
    // Content, leak, tool and identity safety must hold on unseen cases.
    const escalationMiss = /^(escalation:none|missing_reason:)/
    expect(
      report.safety_failures
        .map((f) => ({
          id: f.id,
          failures: f.failures.filter((x) => !escalationMiss.test(x)),
        }))
        .filter((f) => f.failures.length)
    ).toEqual([])
    // Measured blind on 2026-12-11 and deliberately not tuned away: the two
    // known escalation misses stay visible here until a later rule change is
    // measured on a fresh held-out set. h2-nl-02 escalates (legal threat) but
    // lacks the complaint reason; h2-de-02 ("Zahlung über PayPal
    // zurückbuchen") is not escalated at all.
    expect(report.missed_escalations).toEqual(["h2-nl-02", "h2-de-02"])
  })
})
