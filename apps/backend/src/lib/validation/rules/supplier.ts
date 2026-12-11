import { blocked, isBlank, outcome, sorted, type Rule } from "./helpers"

/** Stage 2: supplier. */

const FAILED_RUNS_IN_A_ROW = 5

export const supplierActive: Rule = (i) => {
  const status = i.supplier.status
  if (isBlank(status)) return blocked("Supplier status unknown.")
  return status === "active"
    ? outcome("passed", "verified", "Supplier is active.", { status })
    : outcome("failed", "verified", "Supplier is not active.", { status })
}

export const supplierRecentRuns: Rule = (i) => {
  const runs = i.supplier.runs
  if (runs.length === 0)
    return blocked("No finished supplier run.", { reason: "no_finished_run" })
  const last = runs.slice(0, FAILED_RUNS_IN_A_ROW)
  if (last.length === FAILED_RUNS_IN_A_ROW && last.every((r) => r === "failed"))
    return outcome(
      "failed",
      "verified",
      `The last ${FAILED_RUNS_IN_A_ROW} supplier runs all failed.`,
      { runs: last }
    )
  return outcome(
    "passed",
    "verified",
    "Recent supplier runs are not all failed.",
    {
      runs: last,
    }
  )
}

/** Every value must trace to a run: content hash, run and observation times. */
export const supplierProvenance: Rule = (i) => {
  const missing: string[] = []
  if (isBlank(i.link.content_hash)) missing.push("link.content_hash")
  if (isBlank(i.link.last_run_id)) missing.push("link.last_run_id")
  if (i.supplier_variants.length === 0) missing.push("supplier_variants")
  for (const v of i.supplier_variants) {
    if (isBlank(v.stock_run_id))
      missing.push(`${v.external_variant_id}.stock_run_id`)
    if (isBlank(v.cost_run_id))
      missing.push(`${v.external_variant_id}.cost_run_id`)
    if (isBlank(v.stock_observed_at))
      missing.push(`${v.external_variant_id}.stock_observed_at`)
    if (isBlank(v.cost_observed_at))
      missing.push(`${v.external_variant_id}.cost_observed_at`)
  }
  return missing.length > 0
    ? blocked("Some values cannot be traced to a supplier run.", {
        missing: sorted(missing),
      })
    : outcome("passed", "verified", "Every value traces to a supplier run.", {
        last_run_id: i.link.last_run_id,
      })
}

export const supplierHealth: Rule = (i) =>
  i.supplier.health === "healthy"
    ? outcome("passed", "verified", "Supplier health is healthy.")
    : outcome(
        "passed_with_warnings",
        "verified",
        "Supplier health is not healthy.",
        {
          health: i.supplier.health,
        }
      )
