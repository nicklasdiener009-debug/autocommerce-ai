import { randomUUID } from "node:crypto"
import {
  LockContentionError,
  type LockPort,
} from "../../supplier/orchestrator/lock"
import { evaluateCommercial } from "../../validation/commercial"
import type { ValidationInputs } from "../../validation/types"
import { productStatusAfter, publicationPlan } from "../plan"
import {
  LAUNCH_RULES_VERSION,
  type ProductStatus,
  type PublicationEvent,
  type PublicationStep,
  type StorePrice,
  type StoreProfile,
  type StoreState,
} from "../types"
import {
  contentGateFailed,
  contentGateUnavailable,
  evaluateContentGate,
} from "./content-gate"
import {
  LaunchError,
  busy,
  conflict,
  lockUnavailable,
  notFound,
} from "./errors"
import {
  approvalBinding,
  checkApproval,
  currentEvidence,
  getPackage,
  requireLaunchApproval,
} from "./package"
import type { LaunchDeps, PublicationActor } from "./ports"
import {
  liveStoreIds,
  loadInputs,
  matchesIntended,
  readState,
  type ProductState,
} from "./state"

/**
 * Publication, unpublication and rollback of a product in one store
 * (product-lifecycle.md section 7.2), under a lock per product.
 *
 * The approval lives in the `lifecycle` module and `publication_event` in
 * `store_launch`, which have separate transaction managers, so a publication
 * runs this sequence instead of one transaction:
 *  (a) insert the event `pending` with `approval_id` (the unique index stops
 *      a second event for one approval) and the before and intended states;
 *  (b) `consumeApproval` with the recomputed package hash; on a refusal the
 *      event is marked `failed` and nothing in Medusa has changed;
 *  (c) remove the product's links to sales channels that are neither the
 *      target store's nor a store where the product is live;
 *  (d) run the `publicationPlan` steps;
 *  (e) read back, write `after`, mark `applied`, record the lifecycle move.
 * A failure in (c)-(e) undoes the plan and marks the event `failed`. A crash
 * leaves the event `pending` for the recovery job.
 */

const STATE_APPROVED = 6
const STATE_PUBLISHED = 7

/** Seconds a publication may hold the product lock. */
export const PUBLICATION_LOCK_TTL_S = 120

export const publicationLockKey = (product_id: string) =>
  `store-launch:publication:${product_id}`

/** A held product lock; `renew` extends the lease or throws `lock_lost`. */
export type ProductLease = { renew(): Promise<void> }

export const lockLost = () =>
  new LaunchError(
    "lock_lost",
    409,
    "the publication lock expired; the recovery job finishes the publication"
  )

export async function withProductLock<T>(
  lock: LockPort,
  product_id: string,
  job: (lease: ProductLease) => Promise<T>
): Promise<T> {
  const key = publicationLockKey(product_id)
  const owner = randomUUID()
  try {
    await lock.acquire(key, owner, PUBLICATION_LOCK_TTL_S)
  } catch (e) {
    throw e instanceof LockContentionError ? busy() : lockUnavailable()
  }
  const lease: ProductLease = {
    async renew() {
      try {
        // Acquiring again with the same owner extends the lease.
        await lock.acquire(key, owner, PUBLICATION_LOCK_TTL_S)
      } catch {
        throw lockLost()
      }
    },
  }
  try {
    return await job(lease)
  } finally {
    await lock.release(key, owner).catch(() => undefined)
  }
}

/**
 * The deps with every Medusa write preceded by a lease renewal, so no write
 * happens once another process could hold the product lock.
 */
export function leased(deps: LaunchDeps, lease: ProductLease): LaunchDeps {
  const c = deps.catalogue
  const renewing =
    <A extends unknown[]>(fn: (...a: A) => Promise<void>) =>
    async (...a: A) => {
      await lease.renew()
      return fn(...a)
    }
  return {
    ...deps,
    catalogue: {
      product: (id) => c.product(id),
      contentFacts: (id) => c.contentFacts(id),
      setStorePrices: renewing((s, p) => c.setStorePrices(s, p)),
      removeStorePrices: renewing((s, v) => c.removeStorePrices(s, v)),
      link: renewing((p, ch) => c.link(p, ch)),
      unlink: renewing((p, ch) => c.unlink(p, ch)),
      setStatus: renewing((p, st) => c.setStatus(p, st)),
    },
  }
}

/**
 * The variants whose restored store price would fail the margin rule
 * (D-032 item 1) with today's costs, or whose margin cannot be computed.
 * The store market's prices in `inputs` are replaced by `restored`.
 */
export function restoredMarginShortfall(
  inputs: ValidationInputs,
  store: Pick<StoreProfile, "market">,
  restored: readonly StorePrice[]
): string[] {
  const own = restored.filter((p) => p.market === store.market)
  const margin = evaluateCommercial({
    ...inputs,
    prices: [
      ...inputs.prices.filter((p) => p.market !== store.market),
      ...own.map((p) => ({
        variant_id: p.variant_id,
        market: p.market,
        price: { currency: "EUR" as const, amount_minor: p.amount },
        includes_vat: p.tax_inclusive,
      })),
    ],
  }).find((r) => r.check_id === "commercial.margin")
  const pairs = ((margin?.details as { pairs?: unknown[] } | undefined)
    ?.pairs ?? []) as {
    variant_id: string
    market: string
    status: string
    calculation: unknown
  }[]
  const short = new Set<string>()
  for (const v of inputs.variants) {
    const pair = pairs.find(
      (x) => x.variant_id === v.id && x.market === store.market
    )
    if (!pair || pair.calculation === null || pair.status === "failed")
      short.add(v.id)
  }
  return [...short].sort()
}

/** The status the product must have once `store` has `linked`. */
const statusWith = (
  store_id: string,
  linked: boolean,
  live: readonly string[]
): ProductStatus => {
  const others = live.filter((s) => s !== store_id)
  return productStatusAfter(linked ? [...others, store_id] : others)
}

async function runSteps(
  deps: LaunchDeps,
  store: StoreProfile,
  product_id: string,
  steps: PublicationStep[]
): Promise<void> {
  for (const step of steps) {
    // A plan names only its own store; anything else is a programming error.
    if ("store_id" in step && step.store_id !== store.id)
      throw new LaunchError(
        "plan_store_mismatch",
        409,
        "a plan step names another store"
      )
    switch (step.kind) {
      case "set_store_prices":
        await deps.catalogue.setStorePrices(store, step.prices)
        break
      case "remove_store_prices":
        await deps.catalogue.removeStorePrices(store, step.variant_ids)
        break
      case "link_store":
        await deps.catalogue.link(product_id, store.sales_channel_id)
        break
      case "unlink_store":
        await deps.catalogue.unlink(product_id, store.sales_channel_id)
        break
      case "set_product_status":
        await deps.catalogue.setStatus(product_id, step.status)
        break
    }
  }
}

/**
 * Moves the store from what Medusa shows now to `target`: every step is
 * computed from a fresh read, so running it again is safe.
 */
async function converge(
  deps: LaunchDeps,
  event: PublicationEvent,
  store: StoreProfile,
  target: StoreState
): Promise<{ after: ProductState; status: ProductStatus }> {
  const current = await readState(deps, event.link_id, event.product_id, store)
  const live = await liveStoreIds(deps, event.product_id)
  const others = live.filter((s) => s !== store.id)
  const steps = publicationPlan(current.store, target, {
    store_id: store.id,
    other_live_store_ids: others,
  })
  await runSteps(deps, store, event.product_id, steps)
  const after = await readState(deps, event.link_id, event.product_id, store)
  return { after, status: statusWith(store.id, target.linked, live) }
}

/** Channels of the product that belong to no live store and not to `store`. */
async function removeStaleLinks(
  deps: LaunchDeps,
  product_id: string,
  store: StoreProfile
): Promise<string[]> {
  const product = await deps.catalogue.product(product_id)
  if (!product) throw notFound("product")
  const live = new Set(await liveStoreIds(deps, product_id))
  const keep = new Set([store.sales_channel_id])
  for (const s of await deps.stores.listStores())
    if (live.has(s.id) && s.id !== store.id) keep.add(s.sales_channel_id)
  const stale = product.channel_ids.filter((c) => !keep.has(c)).sort()
  for (const channel of stale) await deps.catalogue.unlink(product_id, channel)
  return stale
}

/**
 * Lifecycle state per link (section 7.2): 7 while at least one store is
 * live, else 6. Only moves between 6 and 7. The recovery job calls it for
 * recently applied events, so a move that failed once is recorded later.
 */
export async function syncLifecycle(
  deps: LaunchDeps,
  event: PublicationEvent,
  actor: PublicationActor
): Promise<{ from: number; to: number } | null> {
  const live = await liveStoreIds(deps, event.product_id)
  const state = await deps.lifecycle.currentState(event.link_id)
  const move =
    live.length > 0 && state === STATE_APPROVED
      ? { from: STATE_APPROVED, to: STATE_PUBLISHED }
      : live.length === 0 && state === STATE_PUBLISHED
        ? { from: STATE_PUBLISHED, to: STATE_APPROVED }
        : null
  if (!move) return null
  await deps.lifecycle.recordTransition({
    link_id: event.link_id,
    product_id: event.product_id,
    store_id: event.store_id,
    from: move.from as 6 | 7,
    to: move.to as 6 | 7,
    actor,
    evidence_ref: event.id,
    rule_version: LAUNCH_RULES_VERSION,
  })
  return move
}

export type PublicationOutcome = {
  event: PublicationEvent
  transition: { from: number; to: number } | null
  removed_channel_ids: string[]
}

/**
 * Undoes a publish (back to its before state) and marks it `failed`. Only a
 * publish is undone: an unpublish or rollback is finished forward by the
 * recovery job, because undoing it would put the product online again
 * without an approval (D-032 item 4). An undo never adds a link.
 */
export async function undoEvent(
  deps: LaunchDeps,
  event: PublicationEvent,
  store: StoreProfile
): Promise<PublicationEvent | null> {
  if (event.kind !== "publish")
    throw conflict("undo_not_allowed", "only a publication is undone")
  const current = await deps.catalogue.product(event.product_id)
  const linkedNow = !!current?.channel_ids.includes(store.sales_channel_id)
  const target: StoreState = {
    ...event.before.store,
    linked: event.before.store.linked && linkedNow,
  }
  const { after } = await converge(deps, event, store, target)
  return deps.stores.finishPublicationEvent(event.id, "failed", after)
}

/**
 * Steps (c) to (e) of a pending event. On a failure a publish is undone and
 * marked `failed`; if the undo fails too, or the lock was lost, or the event
 * is an unpublish or rollback (finished forward, never undone), the event
 * stays `pending` for the recovery job.
 */
export async function applyEvent(
  deps: LaunchDeps,
  event: PublicationEvent,
  store: StoreProfile,
  actor: PublicationActor
): Promise<PublicationOutcome> {
  let finished: PublicationEvent | null
  let removed: string[] = []
  try {
    if (event.kind === "publish")
      removed = await removeStaleLinks(deps, event.product_id, store)
    const { after, status } = await converge(
      deps,
      event,
      store,
      event.intended.store
    )
    if (!matchesIntended(after, event.intended.store, status))
      throw conflict(
        "publication_read_back_mismatch",
        "Medusa does not show the intended state after the publication"
      )
    finished = await deps.stores.finishPublicationEvent(
      event.id,
      "applied",
      after
    )
    if (!finished)
      throw conflict(
        "publication_finished_elsewhere",
        "the publication was finished by another process"
      )
  } catch (e) {
    const lost = e instanceof LaunchError && e.code === "lock_lost"
    try {
      // Never undo what another process finished (an expired lock).
      const fresh = await deps.stores.getPublicationEvent(event.id)
      if (fresh?.status === "pending" && event.kind === "publish" && !lost)
        await undoEvent(deps, event, store)
    } catch (undoError) {
      deps.logger.warn("publication.undo_failed", {
        event_id: event.id,
        error: undoError instanceof Error ? undoError.name : "unknown",
      })
    }
    deps.logger.warn("publication.failed", {
      event_id: event.id,
      kind: event.kind,
      code: e instanceof LaunchError ? e.code : "error",
    })
    if (e instanceof LaunchError) throw e
    if (event.kind !== "publish")
      throw new LaunchError(
        "publication_incomplete",
        409,
        "the change could not be finished yet; the recovery job finishes it"
      )
    throw new LaunchError(
      "publication_failed",
      409,
      "the publication failed and was undone"
    )
  }
  let transition: PublicationOutcome["transition"] = null
  try {
    transition = await syncLifecycle(deps, finished, actor)
  } catch (e) {
    // The store state is applied and recorded; the recovery job's lifecycle
    // pass records the move (recoverPublications).
    deps.logger.warn("publication.lifecycle_failed", {
      event_id: finished.id,
      error: e instanceof Error ? e.name : "unknown",
    })
  }
  return { event: finished, transition, removed_channel_ids: removed }
}

/** The store switch and setup checks a publication needs (409 otherwise). */
async function requirePublishable(
  deps: LaunchDeps,
  store: StoreProfile
): Promise<void> {
  if (!store.publication_enabled)
    throw conflict("publication_disabled", "publication is off for this store")
  if (store.restart_required)
    throw conflict(
      "restart_required",
      "the store needs a restart of the API server and worker first"
    )
  const problems = await deps.inspectStore(store.id)
  if (problems.length)
    throw new LaunchError(
      "store_misconfigured",
      409,
      `store setup is not valid: ${problems.join(", ")}`
    )
}

/**
 * Publishes a package's product in its store with a `publication` approval.
 * Refuses unless the store switch is on, no restart is due, the store passes
 * its setup check, the record is in state 6 or 7, the package's evidence is
 * unchanged, a valid launch approval exists and the publication approval is
 * valid for this product, store and evidence.
 */
export async function publish(
  outer: LaunchDeps,
  input: { package_id: string; approval_id: string; store_id?: string },
  actor: PublicationActor
): Promise<PublicationOutcome> {
  // With store_id (the admin route, contract 12) another store's package is 404.
  const pkg = await getPackage(outer, input.package_id, input.store_id)
  return withProductLock(outer.lock, pkg.product_id, async (lease) => {
    const deps = leased(outer, lease)
    const store = await deps.stores.getStore(pkg.store_id)
    await requirePublishable(deps, store)
    const state = await deps.lifecycle.currentState(pkg.link_id)
    if (state !== STATE_APPROVED && state !== STATE_PUBLISHED)
      throw conflict(
        "launch_not_approved",
        "the launch is not approved (state 6) yet"
      )
    const evidence = await currentEvidence(deps, pkg)
    const hash = evidence.evidence_hash
    await requireLaunchApproval(deps, pkg, hash)
    const binding = approvalBinding(pkg, "publication")
    await checkApproval(deps, input.approval_id, binding, hash)

    // A pause stops the publication before the approval is consumed, so the
    // approval stays usable once the pause is lifted (6.5, AG-015-09).
    await requireNotPaused(deps, store.id)

    // Content quality, before the approval is consumed so it stays usable
    // once the content is fixed (AG-007-22). Fails closed.
    await requireContentReady(deps, pkg.link_id, store)

    const before = await readState(deps, pkg.link_id, pkg.product_id, store)
    const live = await liveStoreIds(deps, pkg.product_id)
    const event = await deps.stores.insertPublicationEvent({
      link_id: pkg.link_id,
      product_id: pkg.product_id,
      store_id: store.id,
      kind: "publish",
      approval_id: input.approval_id,
      before,
      intended: {
        product_status: statusWith(store.id, true, live),
        store: {
          linked: true,
          prices: pkg.prices.map(({ margin_bp: _m, ...p }) => p),
        },
      },
      actor_type: actor.actor_type,
      actor_id: actor.actor_id,
    })
    try {
      // The evidence is collected again at consumption: a change since the
      // checks above (a price edit) refuses the approval.
      await deps.lifecycle.consumeApproval(
        input.approval_id,
        binding,
        async () => (await currentEvidence(deps, pkg)).evidence_hash,
        async () => null
      )
    } catch (e) {
      await deps.stores.finishPublicationEvent(event.id, "failed", before)
      throw e
    }
    // The recovery job may have failed a stalled event meanwhile.
    if ((await deps.stores.getPublicationEvent(event.id))?.status !== "pending")
      throw conflict(
        "publication_finished_elsewhere",
        "the publication was finished by another process"
      )
    return applyEvent(deps, event, store, actor)
  })
}

/** 409 `content_gate_failed` (reasons) or `content_gate_unavailable`. */
export async function requireContentReady(
  deps: LaunchDeps,
  link_id: string,
  store: StoreProfile
): Promise<void> {
  let reasons
  try {
    const { inputs } = await loadInputs(deps, link_id, store)
    const facts = await deps.catalogue.contentFacts(inputs.product_id)
    reasons = evaluateContentGate(inputs, facts, store)
  } catch {
    throw contentGateUnavailable()
  }
  if (reasons.length) throw contentGateFailed(reasons)
}

/** `publication.publish` governance action (catalogue 6.6). */
export const PUBLISH_ACTION = "publication.publish"

/** 409 `paused` while a pause stops `publication.publish` in this store. */
export async function requireNotPaused(deps: LaunchDeps, store_id: string) {
  // Fail closed: an unknown status refuses too.
  if (
    (await deps.pauseStatus({ action: PUBLISH_ACTION, store_id })) !== "clear"
  )
    throw conflict(
      "paused",
      `${PUBLISH_ACTION} is paused by an active governance pause`,
      { action: PUBLISH_ACTION }
    )
}

/**
 * Removes the product from one store (signed-in admin, no approval, D-032
 * item 4). Only that store's link changes; the product becomes `draft` when
 * no store is live any more. Going online again needs a new approval.
 */
export async function unpublish(
  outer: LaunchDeps,
  input: { link_id: string; store_id: string },
  actor: PublicationActor
): Promise<PublicationOutcome> {
  const link = await outer.validation.source.findLink(input.link_id)
  if (!link) throw notFound("link")
  if (!link.product_id) throw notFound("product")
  const product_id = link.product_id
  return withProductLock(outer.lock, product_id, async (lease) => {
    const deps = leased(outer, lease)
    const store = await deps.stores.getStore(input.store_id)
    const before = await readState(deps, input.link_id, product_id, store)
    if (!before.store.linked)
      throw conflict("not_published", "the product is not in this store")
    const live = await liveStoreIds(deps, product_id)
    const event = await deps.stores.insertPublicationEvent({
      link_id: input.link_id,
      product_id,
      store_id: store.id,
      kind: "unpublish",
      approval_id: null,
      before,
      intended: {
        product_status: statusWith(store.id, false, live),
        store: { linked: false, prices: before.store.prices },
      },
      actor_type: actor.actor_type,
      actor_id: actor.actor_id,
    })
    return applyEvent(deps, event, store, actor)
  })
}

/**
 * Rolls back the latest applied event of a product in a store: restores that
 * store's link and prices from the event's before state, as a new event.
 * Refused when it would put the product online again (that needs a new
 * approval, D-032 item 4) or when a later event of the store exists.
 */
export async function rollback(
  outer: LaunchDeps,
  input: { event_id: string; store_id?: string },
  actor: PublicationActor
): Promise<PublicationOutcome> {
  const target = await outer.stores.getPublicationEvent(input.event_id)
  // With store_id (the admin route, contract 12) another store's event is 404.
  if (
    !target ||
    (input.store_id !== undefined && target.store_id !== input.store_id)
  )
    throw notFound("event")
  return withProductLock(outer.lock, target.product_id, async (lease) => {
    const deps = leased(outer, lease)
    const ev = await deps.stores.getPublicationEvent(input.event_id)
    if (!ev || ev.status !== "applied")
      throw conflict(
        "rollback_not_applied",
        "only an applied event can be rolled back"
      )
    const latest = (await deps.stores.latestAppliedEvents(ev.product_id)).find(
      (e) => e.store_id === ev.store_id
    )
    if (latest?.id !== ev.id)
      throw conflict(
        "rollback_not_latest",
        "a later event of this product and store exists; roll that back first"
      )
    const store = await deps.stores.getStore(ev.store_id)
    const before = await readState(deps, ev.link_id, ev.product_id, store)
    if (ev.before.store.linked && !before.store.linked)
      throw conflict(
        "rollback_would_publish",
        "a rollback never puts a product online again; publish it with a new approval"
      )
    if (ev.before.store.linked) {
      // A linked store never sells at the general price (D-032 item 2).
      const { inputs } = await loadInputs(deps, ev.link_id, store)
      const priced = new Set(
        ev.before.store.prices
          .filter((p) => p.market === store.market)
          .map((p) => p.variant_id)
      )
      if (inputs.variants.some((v) => !priced.has(v.id)))
        throw conflict(
          "rollback_without_store_prices",
          "the restored state would sell a variant without a store price"
        )
      // Costs may have risen since: each restored price still needs the
      // margin a publication needs (D-032 item 1, review C-04).
      const variant_ids = restoredMarginShortfall(
        inputs,
        store,
        ev.before.store.prices
      )
      if (variant_ids.length)
        throw conflict(
          "rollback_below_margin",
          "a restored store price would be below the margin rule with today's costs",
          { variant_ids }
        )
    }
    const live = await liveStoreIds(deps, ev.product_id)
    const event = await deps.stores.insertPublicationEvent({
      link_id: ev.link_id,
      product_id: ev.product_id,
      store_id: store.id,
      kind: "rollback",
      approval_id: null,
      before,
      intended: {
        product_status: statusWith(store.id, ev.before.store.linked, live),
        store: ev.before.store,
      },
      actor_type: actor.actor_type,
      actor_id: actor.actor_id,
    })
    return applyEvent(deps, event, store, actor)
  })
}
