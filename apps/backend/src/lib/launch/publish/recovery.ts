import { readEligibility } from "../../validation/run/run"
import type { PublicationEvent, StoreProfile } from "../types"
import { LaunchError } from "./errors"
import type { LaunchDeps, PublicationActor } from "./ports"
import {
  PUBLISH_ACTION,
  applyEvent,
  leased,
  syncLifecycle,
  undoEvent,
  withProductLock,
} from "./publish"
import { readState } from "./state"

/**
 * Publication recovery (product-lifecycle.md section 7.2): finishes or undoes
 * `pending` events that a crashed process left behind, under the product
 * lock. A publish whose approval was never consumed changed nothing in
 * Medusa and is marked `failed`. A consumed one is finished only while the
 * link is still eligible for the store and the store switch, restart flag
 * and setup check still allow it; otherwise it is undone. An unpublish or a
 * rollback is finished forward and never undone (undoing it would put the
 * product online again); a rollback that would link the product again is
 * marked `failed` without a change. Lifecycle moves that failed after an
 * event was applied are recorded afterwards.
 */

/** Pending events younger than this belong to a publication still running. */
export const RECOVERY_MIN_AGE_MS = 5 * 60 * 1000
export const RECOVERY_BATCH = 50

export const RECOVERY_ACTOR: PublicationActor = {
  actor_type: "system",
  actor_id: "publication-recovery",
}

export type RecoveryCounts = {
  checked: number
  applied: number
  failed: number
  skipped: number
}

async function publishMayFinish(
  deps: LaunchDeps,
  event: PublicationEvent,
  store: StoreProfile
): Promise<boolean> {
  if (!store.publication_enabled || store.restart_required) return false
  if ((await deps.inspectStore(store.id)).length) return false
  const e = await readEligibility(deps.validation, event.link_id, store.id)
  return e.eligible
}

async function recoverOne(
  outer: LaunchDeps,
  event: PublicationEvent
): Promise<"applied" | "failed" | "skipped"> {
  return withProductLock(outer.lock, event.product_id, async (lease) => {
    const deps = leased(outer, lease)
    const ev = await deps.stores.getPublicationEvent(event.id)
    if (!ev || ev.status !== "pending") return "skipped"
    const store = await deps.stores.getStore(ev.store_id)

    if (ev.kind === "publish") {
      const approval = ev.approval_id
        ? await deps.lifecycle.getApproval(ev.approval_id)
        : null
      if (!approval?.consumed_at) {
        // Stopped before step (b): nothing in Medusa changed.
        const now = await readState(deps, ev.link_id, ev.product_id, store)
        await deps.stores.finishPublicationEvent(ev.id, "failed", now)
        return "failed"
      }
      // A pause stops finishing a publication: undo it (6.5). Only a definite
      // pause undoes; when governance cannot answer, the event stays pending
      // and the next run tries again (IR-W2-55 M1).
      const pause = await deps.pauseStatus({
        action: PUBLISH_ACTION,
        store_id: store.id,
      })
      if (pause === "unknown") {
        deps.logger.warn("publication.recovery_pause_unknown", {
          event_id: ev.id,
        })
        return "skipped"
      }
      if (pause === "paused" || !(await publishMayFinish(deps, ev, store))) {
        await undoEvent(deps, ev, store)
        return "failed"
      }
    } else if (ev.intended.store.linked) {
      // A rollback that keeps a link: never link the product again.
      const now = await readState(deps, ev.link_id, ev.product_id, store)
      if (!now.store.linked) {
        await deps.stores.finishPublicationEvent(ev.id, "failed", now)
        return "failed"
      }
    }
    try {
      await applyEvent(deps, ev, store, RECOVERY_ACTOR)
      return "applied"
    } catch (e) {
      if (e instanceof LaunchError) return "failed"
      throw e
    }
  })
}

/**
 * Records lifecycle moves (6 ↔ 7) that failed after an event was applied,
 * for the products of the latest applied events.
 */
async function reconcileLifecycle(deps: LaunchDeps, limit: number) {
  const { events } = await deps.stores.listPublicationEvents(
    { status: "applied" },
    { limit }
  )
  const seen = new Set<string>()
  for (const ev of events) {
    if (seen.has(ev.link_id)) continue
    seen.add(ev.link_id)
    try {
      await withProductLock(deps.lock, ev.product_id, () =>
        syncLifecycle(deps, ev, RECOVERY_ACTOR)
      )
    } catch (e) {
      deps.logger.warn("publication.lifecycle_reconcile_skipped", {
        event_id: ev.id,
        code: e instanceof LaunchError ? e.code : "error",
      })
    }
  }
}

export async function recoverPublications(
  deps: LaunchDeps,
  opts: { limit?: number } = {}
): Promise<RecoveryCounts> {
  const cutoff = new Date(deps.now().getTime() - RECOVERY_MIN_AGE_MS)
  const pending = await deps.stores.listPendingPublicationEvents(
    cutoff,
    opts.limit ?? RECOVERY_BATCH
  )
  const counts: RecoveryCounts = {
    checked: pending.length,
    applied: 0,
    failed: 0,
    skipped: 0,
  }
  for (const ev of pending) {
    try {
      counts[await recoverOne(deps, ev)]++
    } catch (e) {
      counts.skipped++
      deps.logger.warn("publication.recovery_skipped", {
        event_id: ev.id,
        code: e instanceof LaunchError ? e.code : "error",
      })
    }
  }
  await reconcileLifecycle(deps, opts.limit ?? RECOVERY_BATCH)
  return counts
}
