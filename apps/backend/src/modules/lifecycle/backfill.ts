import { LifecycleError } from "./errors"
import { LIFECYCLE_STATES, type Actor, type LifecycleState } from "./rules"
import type { TransitionInput } from "./service"

/**
 * Back-fill of lifecycle states 1-2 (product-lifecycle.md section 5.1) from
 * PROMPT-004 data: `supplier_product_link` rows and supplier sync run
 * reports. Idempotent: it only moves a record forward from its current state
 * (none -> 1 -> 2), so a second run writes nothing. It never moves a record
 * back and never goes past state 2.
 */

export const BACKFILL_RULE_VERSION = "lifecycle-backfill-v1"
export const BACKFILL_ACTOR: Actor = {
  actor_type: "system",
  actor_id: "lifecycle-backfill",
}

/** The link fields the back-fill reads. */
export type BackfillLink = {
  id: string
  product_id: string | null
  content_hash: string | null
  last_run_id: string | null
  last_result: string | null
  quarantine: unknown
}

/** Latest results that mean the record did not pass canonical validation. */
const NOT_NORMALISED = new Set(["quarantined", "failed", "blocked"])

/**
 * State 2 gate (section 2): the catalogue holds the record's validated values
 * (content applied, so `content_hash` is set), a Medusa product exists, and
 * the record is not quarantined or failing now.
 */
export function isNormalised(link: BackfillLink): boolean {
  const q = link.quarantine
  const quarantined =
    q !== null && q !== undefined && !(Array.isArray(q) && q.length === 0)
  return (
    !!link.product_id &&
    !!link.content_hash &&
    !quarantined &&
    !NOT_NORMALISED.has(link.last_result ?? "")
  )
}

/** The transitions the back-fill would write for one link, in order. */
export function planBackfill(
  link: BackfillLink,
  current: LifecycleState | null,
  runExists: (runId: string) => boolean
): TransitionInput[] {
  const out: TransitionInput[] = []
  const base = {
    link_id: link.id,
    product_id: link.product_id ?? null,
    actor: BACKFILL_ACTOR,
    rule_version: BACKFILL_RULE_VERSION,
  }
  let state = current
  if (state === null) {
    // Evidence: the run report that last saw the record, else the link.
    const run = link.last_run_id
    out.push({
      ...base,
      from: null,
      to: LIFECYCLE_STATES.supplier_record,
      evidence_ref: run && runExists(run) ? run : link.id,
    })
    state = LIFECYCLE_STATES.supplier_record
  }
  if (state === LIFECYCLE_STATES.supplier_record && isNormalised(link)) {
    out.push({
      ...base,
      from: LIFECYCLE_STATES.supplier_record,
      to: LIFECYCLE_STATES.normalised_product,
      evidence_ref: link.id,
    })
  }
  return out
}

export type BackfillPorts = {
  /** Links ordered by id, `limit` at a time after `afterId`. */
  links(afterId: string | null, limit: number): Promise<BackfillLink[]>
  /** Which of these run IDs have a stored run report. */
  existingRuns(runIds: string[]): Promise<Set<string>>
  currentStates(linkIds: string[]): Promise<Map<string, LifecycleState>>
  recordTransition(input: TransitionInput): Promise<unknown>
}

export type BackfillReport = {
  links: number
  written: { to_1: number; to_2: number }
  /** Moved concurrently by another writer (409 gate_not_met); left as is. */
  conflicts: number
}

export async function runBackfill(
  ports: BackfillPorts,
  pageSize = 500
): Promise<BackfillReport> {
  const report: BackfillReport = {
    links: 0,
    written: { to_1: 0, to_2: 0 },
    conflicts: 0,
  }
  let after: string | null = null
  for (;;) {
    const page = await ports.links(after, pageSize)
    if (!page.length) break
    after = page[page.length - 1].id
    report.links += page.length
    const runIds = [
      ...new Set(
        page.map((l) => l.last_run_id).filter((r): r is string => !!r)
      ),
    ]
    const runs = runIds.length
      ? await ports.existingRuns(runIds)
      : new Set<string>()
    const states = await ports.currentStates(page.map((l) => l.id))
    for (const link of page) {
      const plan = planBackfill(link, states.get(link.id) ?? null, (r) =>
        runs.has(r)
      )
      for (const t of plan) {
        try {
          await ports.recordTransition(t)
        } catch (e) {
          if (e instanceof LifecycleError && e.code === "gate_not_met") {
            report.conflicts++
            break
          }
          throw e
        }
        if (t.to === LIFECYCLE_STATES.supplier_record) report.written.to_1++
        else report.written.to_2++
      }
    }
    if (page.length < pageSize) break
  }
  return report
}
