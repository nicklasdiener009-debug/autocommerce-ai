/**
 * Labels for the controlled business simulation (commerce-operations.md 1.3,
 * 2.5 and 10; owner prompt PROMPT-009-015 sections 26, 120 and 121). Pure.
 *
 * Every step and every adversarial case carries exactly one label:
 * - `real-local`: our real code path end to end in the local test stack
 *   (Postgres, Redis, Medusa, our modules and routes); no external party
 *   takes part, data is synthetic.
 * - `simulated`: at least one external party in the step is a stand-in (the
 *   simulation supplier connector, the local Stripe fixture with locally
 *   signed webhooks, the in-memory mail transport). Our code path is still
 *   real; the external answer is not.
 * - `todo`: the step needs a package that is not on the base yet; it is
 *   shown, never counted as passed.
 *
 * Nothing in this programme talks to a live supplier, carrier, payment
 * provider, ad platform, mail server or AI model (EUR 0, D-014).
 */
export const STEP_LABELS = ["real-local", "simulated", "todo"] as const
export type StepLabel = (typeof STEP_LABELS)[number]

/** External stand-ins a step may use; listed in the report next to the label. */
export const STAND_INS = [
  "stripe-fixture",
  "simulation-supplier",
  "memory-mail",
  "scripted-governance",
  "scripted-stripe-refund",
  "mock-ad-channel",
  "synthetic-data",
] as const
export type StandIn = (typeof STAND_INS)[number]

/** `simulated` exactly when a stand-in other than synthetic data takes part. */
export function labelFor(stand_ins: readonly StandIn[]): StepLabel {
  return stand_ins.some((s) => s !== "synthetic-data")
    ? "simulated"
    : "real-local"
}

/** How a recorded result reads in the report. */
export const RESULT_TEXT = {
  passed: "PASSED",
  failed: "FAILED",
  todo: "TODO (not run)",
  not_reached: "NOT REACHED",
} as const
export type StepResult = keyof typeof RESULT_TEXT
