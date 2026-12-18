import type { MedusaContainer } from "@medusajs/framework/types"
import {
  EXPIRY_ACTOR,
  containerSweepDeps,
} from "../lib/validation/expiry/medusa"
import { sweepExpiry } from "../lib/validation/expiry/sweep"
import { recordJobFailure } from "../lib/alerts/medusa"

/**
 * Links checked per sweep. Every 10 minutes this covers 1,200 links an hour;
 * a check is a handful of reads, so one sweep stays well below the interval.
 * Raise it when the validated catalogue outgrows a pass of a few hours.
 */
export const EXPIRY_BATCH = 200

/**
 * Where the next sweep continues. In memory on purpose: after a restart, or in
 * a second process, the pass only starts again, and checks are idempotent.
 */
let next: string | null = null

/**
 * Validation expiry sweep (product-lifecycle.md section 7.1): finds what the
 * sync and cost alert hooks cannot see or missed, such as edits in the Medusa
 * admin and interrupted checks.
 */
export default async function validationExpiry(container: MedusaContainer) {
  const deps = containerSweepDeps(container)
  try {
    const r = await sweepExpiry(deps, {
      actor: EXPIRY_ACTOR,
      after: next,
      limit: EXPIRY_BATCH,
    })
    next = r.next
    if (r.counts.checked) deps.logger.info("validation_expiry.sweep", r.counts)
  } catch (e) {
    // The links could not be listed; the next sweep starts at the same place.
    deps.logger.warn("validation_expiry.sweep_failed", {
      error: e instanceof Error ? e.name : "unknown",
    })
    await recordJobFailure(container, config.name)
  }
}

export const config = {
  name: "ac-validation-expiry",
  schedule: "*/10 * * * *",
}
