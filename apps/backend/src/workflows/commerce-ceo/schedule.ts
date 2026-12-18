import { previousPeriod } from "../../lib/commerce-ceo/report"
import type { GovernanceActor } from "../../lib/ops/governance-port"
import { COMMERCE_CEO_MODULE } from "../../modules/commerce-ceo"
import type CommerceCeoModuleService from "../../modules/commerce-ceo/service"
import { generateReport } from "./reports"
import { storeExists } from "./sources"
import { runOperatingCycle } from "./workflow"

/**
 * Scheduled business operations (6.8: business scheduling is allowed for
 * product operations; it never replaces UPDATE STATUS for the development
 * checklist). Off unless COMMERCE_CEO_SCHEDULE=on. Only stores with an
 * active objective take part. The jobs write records only: cycles,
 * decisions, approval requests and reports; nothing is sent.
 */
type Container = { resolve: (key: string) => unknown }

export const SCHEDULE_ENV = "COMMERCE_CEO_SCHEDULE"
export const CYCLE_SLOT_MS = 30 * 60 * 1000
/** How early a tick may fire and still count as the next slot (IR-W2-108 M1). */
export const SLOT_EARLY_TOLERANCE_MS = 2 * 60 * 1000
export const CYCLE_JOB_ACTOR: GovernanceActor = {
  type: "system",
  id: "commerce-ceo-cycle-job",
}
export const REPORT_JOB_ACTOR: GovernanceActor = {
  type: "system",
  id: "commerce-ceo-report-job",
}

export function scheduleEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env[SCHEDULE_ENV] === "on"
}

export type ScheduleSummary = { stores: number; ok: number; failed: string[] }

function errorName(e: unknown): string {
  const code = (e as { code?: unknown })?.code
  if (typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(code))
    return code
  return e instanceof Error ? e.name : "unknown"
}

/** Stores with an active objective that still exist (review M1). */
async function stores(container: Container): Promise<string[]> {
  const ceo = container.resolve(COMMERCE_CEO_MODULE) as CommerceCeoModuleService
  const out: string[] = []
  for (const id of await ceo.storesWithObjectives()) {
    if (await storeExists(container, id)) out.push(id)
  }
  return out
}

/** One scheduled cycle per store and 30-minute slot (the slot is the idempotency key). */
export async function runScheduledCycles(
  container: Container,
  now: Date
): Promise<ScheduleSummary> {
  const list = await stores(container)
  // Slot with an asymmetric tolerance (B120-03, IR-W2-108 M1): a tick up to
  // SLOT_EARLY_TOLERANCE_MS early (clock skew, timer drift) takes the next
  // slot, so 11:59:59.9 is the 12:00 cycle and not a duplicate of 11:30; a
  // late tick (worker restart, BullMQ catching up, a stall) keeps its own slot
  // for up to 28 min, so it never steals the next slot's key and drops it.
  const slot = new Date(
    Math.floor((now.getTime() + SLOT_EARLY_TOLERANCE_MS) / CYCLE_SLOT_MS) *
      CYCLE_SLOT_MS
  ).toISOString()
  const out: ScheduleSummary = { stores: list.length, ok: 0, failed: [] }
  for (const store_id of list) {
    try {
      await runOperatingCycle(
        container,
        { store_id, kind: "scheduled", idempotency_key: `sched:${slot}` },
        CYCLE_JOB_ACTOR
      )
      out.ok += 1
    } catch (e) {
      out.failed.push(errorName(e))
    }
  }
  return out
}

/** The previous day's report for every store, and on Mondays the previous week's. */
export async function runScheduledReports(
  container: Container,
  now: Date
): Promise<ScheduleSummary> {
  const list = await stores(container)
  const kinds =
    now.getUTCDay() === 1
      ? (["daily", "weekly"] as const)
      : (["daily"] as const)
  const out: ScheduleSummary = { stores: list.length, ok: 0, failed: [] }
  for (const store_id of list) {
    for (const kind of kinds) {
      const period = previousPeriod(kind, now)
      try {
        await generateReport(
          container,
          {
            store_id,
            kind,
            period,
            idempotency_key: `job:${kind}:${period.start.toISOString()}`,
          },
          REPORT_JOB_ACTOR,
          now
        )
        out.ok += 1
      } catch (e) {
        out.failed.push(errorName(e))
      }
    }
  }
  return out
}
