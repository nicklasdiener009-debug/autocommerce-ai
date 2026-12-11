import type { MeasurementLabel, MissingReason } from "../types"

export type LabelInput = {
  /** Reasons why a value is missing; any reason makes it `incomplete`. */
  reasons: readonly MissingReason[]
  /** false while the order (or any order in a total) is not settled. */
  settled: boolean
  /**
   * Labels of the inputs the value is built from. Counts and revenue pass
   * none; an entered invoice passes `actual`; an `assumed` or
   * `supplier_reported` cost passes `estimated`.
   */
  inputs: readonly MeasurementLabel[]
}

/**
 * `measurement-v1` label, worst first: `incomplete` when anything is missing,
 * `delayed` while not settled, `estimated` when an input is estimated,
 * otherwise `actual`.
 */
export function labelFor(input: LabelInput): MeasurementLabel {
  if (input.reasons.length > 0 || input.inputs.includes("incomplete")) {
    return "incomplete"
  }
  if (!input.settled || input.inputs.includes("delayed")) return "delayed"
  if (input.inputs.includes("estimated")) return "estimated"
  return "actual"
}
