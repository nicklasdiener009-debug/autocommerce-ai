import {
  EXTERNAL_RECORD_ID,
  type ApplyResult,
  type OrderingMode,
  type StockObservation,
  type StockState,
  type StockSync,
  type SupplierId,
} from "../contract"
import {
  commitIsolated,
  EMPTY_COMMIT,
  groupBy,
  keyFor,
  payloadText,
  setResult,
  absentOffers,
  snapshotKey,
  type Candidate,
} from "./batch"
import {
  compareKeys,
  freshness,
  isoOrNull,
  toStored,
  type OrderKey,
  type StoredOrder,
} from "./ordering"
import {
  DEFAULT_STOCK_MAX_AGE_MINUTES,
  SyncError,
  type InventoryVariant,
  type LevelLower,
  type LevelWrite,
  loweredLevel,
  type OfferCommit,
  type OfferPatch,
  type OfferRow,
  ownedBySupplier,
  type StockHoldRow,
  type StockSyncDeps,
} from "./ports"
import { massZeroGate, wasInStock } from "./stock-guard"
import { degradedLevel, type OutagePolicy } from "../outage"

/**
 * Stock-only synchronisation (supplier-pipeline.md section 8). Writes only
 * `supplier_offer` stock fields and Medusa inventory levels at the import
 * stock location, for variants owned by the supplier's source. Never
 * titles, descriptions, translations, images, selling prices, publication
 * or protected fields.
 */

export const STOCK_STATES: readonly StockState[] = [
  "in_stock",
  "out_of_stock",
  "backordered",
  "preorder",
  "discontinued",
  "unknown",
]
export const MAX_QUANTITY = 1_000_000

/** The contract's options (v1.2: `feed_generated_at`, `run_started_at`). */
export type StockApplyOptions = Parameters<StockSync["applyStock"]>[2]

export type ValidStock = {
  state: StockState
  quantity: number | null
  observed_at: string
  source_updated_at: string | null
}

/** Defensive re-validation of one observation (contract 6.4). Pure. */
export function validateStock(
  supplierId: SupplierId,
  obs: StockObservation
): { ok: true; value: ValidStock } | { ok: false; code: string } {
  if (obs.supplier_id !== supplierId)
    return { ok: false, code: "supplier_mismatch" }
  if (
    typeof obs.external_variant_id !== "string" ||
    !EXTERNAL_RECORD_ID.test(obs.external_variant_id)
  ) {
    return { ok: false, code: "invalid_identifier" }
  }
  if (!STOCK_STATES.includes(obs.stock_state))
    return { ok: false, code: "invalid_state" }
  const observed_at = isoOrNull(obs.observed_at)
  if (!observed_at) return { ok: false, code: "invalid_timestamp" }
  let source_updated_at: string | null = null
  if (obs.source_updated_at !== undefined) {
    source_updated_at = isoOrNull(obs.source_updated_at)
    if (!source_updated_at) return { ok: false, code: "invalid_timestamp" }
  }
  let quantity: number | null = null
  if (obs.quantity !== undefined && obs.quantity !== null) {
    const q = obs.quantity
    if (
      typeof q !== "number" ||
      !Number.isInteger(q) ||
      q < 0 ||
      q > MAX_QUANTITY
    ) {
      return { ok: false, code: "invalid_quantity" }
    }
    quantity = q
  }
  if (obs.stock_state === "out_of_stock" && quantity !== null && quantity > 0) {
    return { ok: false, code: "conflicting_stock" }
  }
  // `in_stock` without a quantity is treated as unknown: no invented number.
  const state: StockState =
    obs.stock_state === "in_stock" && quantity === null
      ? "unknown"
      : obs.stock_state
  return {
    ok: true,
    value: { state, quantity, observed_at, source_updated_at },
  }
}

/**
 * The Medusa level a state asks for, or null for "leave the level as it
 * is" (contract section 8, "Medusa level from state"). Pure.
 */
export function targetLevel(
  state: StockState,
  quantity: number | null,
  current: number | null
): number | null {
  switch (state) {
    case "in_stock":
      return quantity
    case "out_of_stock":
    case "discontinued":
    case "backordered":
    case "preorder":
      return 0
    case "unknown":
      return current === null ? 0 : null
  }
}

type Cand = Candidate<{ obs: StockObservation; v: ValidStock }>

/** What one variant's observations ask for after folding them in key order. */
type Plan = {
  offer: OfferRow
  /** Newest observation newer than the stored state (sets state fields). */
  state: Cand | null
  /** Newest level-setting observation newer than the stored level evidence. */
  level: Cand | null
  /** Latest observed time among non-stale observations (freshness). */
  observed_at: string | null
}

type Decision = {
  plan: Plan
  writes: LevelWrite[]
  patch: OfferPatch
  /** The target was raised to the reserved quantity (AG8-21). */
  clamped?: boolean
}

const setsLevel = (v: ValidStock) =>
  targetLevel(v.state, v.quantity, 1) !== null

/**
 * Folds one variant's observations (any input order) against the stored
 * offer and records per-observation results for the ones that lose. Pure.
 */
export function foldVariant(
  mode: OrderingMode,
  offer: OfferRow,
  group: Cand[],
  results: ApplyResult[]
): Plan | null {
  const id = offer.external_variant_id
  const sorted = [...group].sort(
    (a, b) =>
      compareKeys(a.key, b.key) ||
      (a.payload < b.payload
        ? -1
        : a.payload > b.payload
          ? 1
          : a.index - b.index)
  )
  let st: StoredOrder = {
    sequence: offer.stock_source_sequence,
    at: offer.stock_order_at,
  }
  let lv: StoredOrder = {
    sequence: offer.stock_level_sequence,
    at: offer.stock_level_order_at,
  }
  let state: Cand | null = null
  let level: Cand | null = null
  let observed_at: string | null = null
  let fresh = false
  const storedPayload = payloadText({
    s: offer.stock_state,
    q: offer.stock_quantity,
  })
  for (const c of sorted) {
    const fs = freshness(mode, c.key, st)
    const fl = setsLevel(c.obs.v) ? freshness(mode, c.key, lv) : "older"
    if (fs === "older" && fl !== "newer") {
      if (fs === "older") setResult(results, c.index, id, "stale_update")
      continue
    }
    fresh = true
    if (
      !observed_at ||
      Date.parse(c.obs.v.observed_at) > Date.parse(observed_at)
    )
      observed_at = c.obs.v.observed_at
    if (fs === "newer") {
      if (state)
        setResult(
          results,
          state.index,
          id,
          "stale_update",
          "superseded_in_batch"
        )
      state = c
      st = toStored(c.key)
    } else if (fs === "equal") {
      const winner = state ?? null
      if (winner) {
        setResult(
          results,
          c.index,
          id,
          winner.payload === c.payload ? "unchanged" : "stale_update",
          winner.payload === c.payload
            ? "duplicate_in_batch"
            : "superseded_in_batch"
        )
      } else {
        setResult(
          results,
          c.index,
          id,
          "unchanged",
          c.payload === storedPayload ? undefined : "order_key_equal_conflict"
        )
      }
    }
    if (fl === "newer") {
      if (level && level !== state)
        setResult(
          results,
          level.index,
          id,
          "stale_update",
          "superseded_in_batch"
        )
      level = c
      lv = toStored(c.key)
    }
  }
  return fresh ? { offer, state, level, observed_at } : null
}

export function createStockSync(deps: StockSyncDeps): StockSync & {
  applyStock(
    supplierId: SupplierId,
    observations: StockObservation[],
    opts: StockApplyOptions
  ): Promise<ApplyResult[]>
  acknowledgeHold(id: string, actor: string): Promise<StockHoldRow>
  degradeForOutage(
    supplierId: SupplierId,
    policy: Pick<OutagePolicy, "stock_mode" | "margin_pct">,
    guard?: DegradeGuard
  ): Promise<number>
} {
  const now = deps.now ?? (() => new Date())

  async function applyStock(
    supplierId: SupplierId,
    observations: StockObservation[],
    opts: StockApplyOptions
  ): Promise<ApplyResult[]> {
    const supplier = await deps.suppliers.getSupplier(supplierId)
    if (!supplier)
      throw new SyncError("supplier_not_found", "supplier not registered")
    const full = opts.mode === "full_reconciliation"
    if (
      full &&
      !(supplier.capabilities.stock_full_snapshot && opts.complete_snapshot)
    ) {
      // Reconciliation from a feed that is not a complete snapshot would
      // mark real offers unknown: refuse before any write.
      throw new SyncError(
        "full_reconciliation_not_allowed",
        "stock feed is not a complete snapshot"
      )
    }
    if (!observations.length && !supplier.mapping.empty_feed_valid) {
      // Never "everything is gone": an empty feed changes nothing.
      throw new SyncError("empty_feed", "empty stock feed")
    }
    const mode = supplier.mapping.ordering
    const at = now()
    const results: ApplyResult[] = new Array(observations.length)

    // 1. Validate and key every observation.
    const cands: Cand[] = []
    observations.forEach((obs, index) => {
      const id =
        typeof obs?.external_variant_id === "string"
          ? obs.external_variant_id
          : ""
      const valid = validateStock(supplierId, obs)
      if (!valid.ok)
        return setResult(results, index, id, "rejected", valid.code)
      const key = keyFor(mode, obs, {
        feed_generated_at: opts.feed_generated_at,
        run_started_at: opts.run_started_at,
        now: at,
      })
      if (!key.ok) return setResult(results, index, id, "rejected", key.code)
      cands.push({
        index,
        obs: { obs, v: valid.value },
        key: key.key,
        payload: payloadText({ s: valid.value.state, q: valid.value.quantity }),
      })
    })

    // 2. Arrival ordering: a run older than the newest applied run is stale.
    if (mode === "arrival" && cands.length) {
      const newest = await deps.store.maxOrderAt(supplierId, "stock")
      const runAt = (cands[0].key as Extract<OrderKey, { kind: "time" }>).at
      if (newest && Date.parse(runAt) < Date.parse(newest)) {
        for (const c of cands)
          setResult(
            results,
            c.index,
            c.obs.obs.external_variant_id,
            "stale_update",
            "stale_run"
          )
        return results
      }
    }

    // 3. Links and offers.
    const groups = groupBy(cands, (c) => c.obs.obs.external_variant_id)
    const ids = [...groups.keys()]
    const links = ids.length
      ? await deps.links.findVariantLinks(supplierId, ids)
      : []
    const linkById = new Map(
      links.filter((l) => l.variant_id).map((l) => [l.external_variant_id, l])
    )
    for (const id of ids) {
      if (!linkById.has(id)) {
        for (const c of groups.get(id)!)
          setResult(results, c.index, id, "not_linked")
      }
    }
    // Medusa variants: ownership, inventory items, current levels. Links to
    // products outside the supplier's `sup-<id>` source (seed, admin,
    // operator imports, other suppliers) are refused before anything is
    // stored (contract v1.3, security M4).
    const variants = linkById.size
      ? await deps.inventory.loadVariants([
          ...new Set([...linkById.values()].map((l) => l.variant_id!)),
        ])
      : new Map<string, InventoryVariant>()
    for (const [id, link] of [...linkById]) {
      const variant = variants.get(link.variant_id!)
      const refuse = !variant
        ? (["not_linked", "variant_missing"] as const)
        : !ownedBySupplier(supplierId, variant.product_external_id)
          ? (["rejected", "not_owned"] as const)
          : null
      if (!refuse) continue
      linkById.delete(id)
      for (const c of groups.get(id)!)
        setResult(results, c.index, id, refuse[0], refuse[1])
    }
    const linkedIds = ids.filter((id) => linkById.has(id))
    const offers = linkedIds.length
      ? await deps.store.ensureOffers(
          linkedIds.map((id) => ({
            supplier_id: supplierId,
            external_variant_id: id,
            variant_id: linkById.get(id)!.variant_id,
            product_id: linkById.get(id)!.product_id,
          }))
        )
      : []
    const offerById = new Map(offers.map((o) => [o.external_variant_id, o]))

    // 4. Fold each variant's observations in key order. Two pieces of
    //    evidence are tracked: the newest state (any observation) and the
    //    newest level (observations whose state sets a level; `unknown`
    //    does not). The result equals one-by-one application in any order.
    const plans: Plan[] = []
    for (const id of linkedIds) {
      const offer = offerById.get(id)
      const group = groups.get(id)!
      if (!offer) {
        for (const c of group)
          setResult(results, c.index, id, "failed", "offer_missing")
        continue
      }
      const plan = foldVariant(mode, offer, group, results)
      if (plan) plans.push(plan)
    }

    // 5. Inventory decisions for owned variants.
    const decisions: Decision[] = []
    for (const plan of plans) {
      const { offer } = plan
      const id = offer.external_variant_id
      const main = plan.state ?? plan.level
      if (!main) {
        // B167-04: an offer lowered during a supplier outage (stale flag) gets
        // its stored level back as soon as the supplier answers again, even
        // when the feed only repeats what is stored.
        decisions.push({
          plan,
          writes: offer.stock_stale
            ? restoreWrites(
                supplierId,
                offer,
                variants.get(offer.variant_id ?? "")
              )
            : [],
          patch: touchPatch(offer, plan.observed_at),
        })
        continue
      }
      const variant = variants.get(offer.variant_id!)
      // Ownership was checked before the offer was created; re-checked
      // here in case the link changed the variant.
      const refuse = !variant
        ? (["not_linked", "variant_missing"] as const)
        : !ownedBySupplier(supplierId, variant.product_external_id)
          ? (["rejected", "not_owned"] as const)
          : !variant.items.length
            ? (["rejected", "no_inventory_item"] as const)
            : null
      if (refuse) {
        for (const c of [plan.state, plan.level])
          if (c) setResult(results, c.index, id, refuse[0], refuse[1])
        continue
      }
      const writes: LevelWrite[] = []
      let clamped = false
      for (const item of variant!.items) {
        let target = plan.level
          ? targetLevel(
              plan.level.obs.v.state,
              plan.level.obs.v.quantity,
              item.level
            )
          : item.level === null
            ? 0 // a variant that never had a level gets 0, never "unlimited"
            : null
        // Medusa keeps stocked >= reserved for open orders (AG8-21): write
        // the reserved quantity instead, so nothing more is available, and
        // report it rather than fail silently.
        const reserved = item.reserved ?? 0
        if (target !== null && target < reserved) {
          target = reserved
          clamped = true
        }
        if (target !== null && target !== item.level) {
          writes.push({
            inventory_item_id: item.inventory_item_id,
            quantity: target,
            create: item.level === null,
          })
        }
      }
      const patch: OfferPatch = touchPatch(offer, plan.observed_at)
      if (plan.state) {
        const v = plan.state.obs.v
        const k = toStored(plan.state.key)
        Object.assign(patch, {
          stock_state: v.state,
          stock_quantity: v.quantity,
          stock_source_updated_at: v.source_updated_at,
          stock_source_sequence:
            plan.state.obs.obs.source_sequence ?? k.sequence,
          stock_order_at: k.at,
          stock_run_id: opts.run_id,
        })
      }
      if (plan.level) {
        const k = toStored(plan.level.key)
        Object.assign(patch, {
          stock_level_sequence: k.sequence,
          stock_level_order_at: k.at,
        })
      }
      decisions.push({ plan, writes, patch, clamped })
    }

    // 5b. stock_mass_zero guard (B130-08): a feed that would zero most of
    //     the supplier's in-stock SKUs writes nothing until an admin
    //     acknowledges it (a repeat never applies by itself).
    const zeroIds = decisions
      .filter(
        (d) =>
          d.plan.level &&
          wasInStock(d.plan.offer) &&
          targetLevel(
            d.plan.level.obs.v.state,
            d.plan.level.obs.v.quantity,
            1
          ) === 0
      )
      .map((d) => d.plan.offer.external_variant_id)
    const gate = await massZeroGate(deps, supplier, zeroIds, {
      run_id: opts.run_id,
      full,
    })
    if (gate.hold) {
      observations.forEach((obs, index) => {
        if (!results[index])
          setResult(
            results,
            index,
            typeof obs?.external_variant_id === "string"
              ? obs.external_variant_id
              : "",
            "pending_review",
            "stock_mass_zero"
          )
      })
      return results
    }

    // 6. Medusa first, then the offer: a failed offer write is re-applied
    //    idempotently by the next run; a failed level write leaves no trace.
    const failedLevels = await writeLevelsIsolated(deps, decisions)
    const committed = decisions.filter((_, i) => !failedLevels.has(i))
    for (const i of failedLevels) {
      const d = decisions[i]
      for (const c of [d.plan.state, d.plan.level]) {
        if (c)
          setResult(
            results,
            c.index,
            d.plan.offer.external_variant_id,
            "failed",
            "inventory_write_failed"
          )
      }
    }
    const failedCommits = await commitIsolated(
      deps.store,
      committed.map((d) => ({ ...EMPTY_COMMIT(), offers: [d.patch] })),
      deps.logger
    )
    committed.forEach((d, i) => {
      const { offer, state, level } = d.plan
      const id = offer.external_variant_id
      if (failedCommits.has(i)) {
        for (const c of [state, level])
          if (c) setResult(results, c.index, id, "failed", "offer_write_failed")
        return
      }
      const stateChanged =
        !!state &&
        (offer.stock_state !== state.obs.v.state ||
          offer.stock_quantity !== state.obs.v.quantity)
      if (state)
        setResult(
          results,
          state.index,
          id,
          stateChanged || d.writes.length ? "applied" : "unchanged",
          d.clamped ? "level_clamped_to_reserved" : undefined
        )
      if (level && level !== state) {
        setResult(
          results,
          level.index,
          id,
          d.writes.length ? "applied" : "unchanged",
          "level_from_older_state"
        )
      }
    })

    // 7. Full reconciliation: offers absent from a complete snapshot become
    //    unknown (never 0; the Medusa level is left as it is), but only if
    //    their stored evidence is older than the snapshot (AG8-20). A stale
    //    snapshot marks nothing.
    if (full) {
      const present = new Set(
        observations.map((o) =>
          typeof o?.external_variant_id === "string"
            ? o.external_variant_id
            : ""
        )
      )
      const snap = snapshotKey(
        mode,
        cands.map((c) => c.key),
        opts.feed_generated_at
      )
      const all = await deps.store.listOffers(supplierId)
      const absent =
        absentOffers(
          mode,
          snap,
          all,
          (o) => ({ sequence: o.stock_source_sequence, at: o.stock_order_at }),
          (o) =>
            !present.has(o.external_variant_id) &&
            o.stock_state !== null &&
            o.stock_state !== "unknown"
        ) ?? []
      if (snap && !absent.length && all.length) {
        deps.logger?.info("supplier_stock_snapshot_marked_none", {
          run: opts.run_id,
        })
      }
      const snapStored = snap ? toStored(snap) : null
      const commits: OfferCommit[] = absent.map((o) => ({
        ...EMPTY_COMMIT(),
        offers: [
          {
            id: o.id,
            stock_state: "unknown",
            stock_quantity: null,
            stock_run_id: opts.run_id,
            // The snapshot is the newest evidence for this offer now.
            stock_source_sequence: snapStored!.sequence,
            stock_order_at: snapStored!.at,
          },
        ],
      }))
      const failed = await commitIsolated(deps.store, commits, deps.logger)
      absent.forEach((o, i) =>
        results.push(
          failed.has(i)
            ? {
                external_variant_id: o.external_variant_id,
                outcome: "failed",
                code: "offer_write_failed",
              }
            : {
                external_variant_id: o.external_variant_id,
                outcome: "applied",
                code: "absent_from_snapshot",
              }
        )
      )
    }
    if (gate.close) {
      // The feed is applied; a failed close only leaves the hold active (a
      // later complete snapshot supersedes it), so it never fails the run.
      try {
        await deps.holds.closeHold(
          gate.close.id,
          gate.close.resolution,
          opts.run_id
        )
      } catch {
        deps.logger?.warn("supplier_stock_hold_close_failed", {
          run: opts.run_id,
          hold: gate.close.id,
        })
      }
      deps.logger?.info("supplier_stock_mass_zero_applied", {
        supplier: supplierId,
        run: opts.run_id,
        hold: gate.close.id,
        resolution: gate.close.resolution,
      })
    }
    deps.logger?.info("supplier_stock_applied", {
      observations: observations.length,
      run: opts.run_id,
    })
    return results
  }

  async function markStale(supplierId: SupplierId, at: Date): Promise<number> {
    const supplier = await deps.suppliers.getSupplier(supplierId)
    if (!supplier)
      throw new SyncError("supplier_not_found", "supplier not registered")
    const minutes =
      supplier.mapping.stock_max_age_minutes ?? DEFAULT_STOCK_MAX_AGE_MINUTES
    const before = new Date(at.getTime() - minutes * 60_000).toISOString()
    const stale = (
      await deps.store.listObservedBefore(supplierId, "stock", before)
    ).filter((o) => !o.stock_stale && o.stock_observed_at !== null)
    // Flag only: the Medusa level and the stored state stay as they are.
    const failed = await commitIsolated(
      deps.store,
      stale.map((o) => ({
        ...EMPTY_COMMIT(),
        offers: [{ id: o.id, stock_stale: true }],
      })),
      deps.logger
    )
    return stale.length - failed.size
  }

  /**
   * Supplier outage degraded mode (B167-04, lib/supplier/outage.ts): lowers
   * the owned Medusa levels of the supplier's in-stock offers to the
   * degraded level (never raises, never below the reserved quantity) and
   * flags them stale, so the next feed restores them. Idempotent. Returns
   * the number of offers whose level was lowered.
   */
  async function degradeForOutage(
    supplierId: SupplierId,
    policy: Pick<OutagePolicy, "stock_mode" | "margin_pct">,
    guard: DegradeGuard = {}
  ): Promise<number> {
    const supplier = await deps.suppliers.getSupplier(supplierId)
    if (!supplier)
      throw new SyncError("supplier_not_found", "supplier not registered")
    const offers = (
      await deps.store.listObservedBefore(supplierId, "stock", END_OF_TIME)
    ).filter((o) => o.variant_id !== null && wasInStock(o))
    let lowered = 0
    // Batches bound the time between the caller's lease check and the writes
    // of each batch (IR-W2-217 L1).
    for (let i = 0; i < offers.length; i += DEGRADE_BATCH) {
      lowered += await degradeBatch(
        supplierId,
        offers.slice(i, i + DEGRADE_BATCH),
        policy,
        guard
      )
    }
    if (lowered)
      deps.logger?.warn("supplier_stock_degraded", {
        supplier: supplierId,
        offers: lowered,
        mode: policy.stock_mode,
      })
    return lowered
  }

  async function degradeBatch(
    supplierId: SupplierId,
    offers: OfferRow[],
    policy: Pick<OutagePolicy, "stock_mode" | "margin_pct">,
    guard: DegradeGuard
  ): Promise<number> {
    const variants = await deps.inventory.loadVariants([
      ...new Set(offers.map((o) => o.variant_id!)),
    ])
    const decisions: { lowers: LevelLower[]; patch: OfferPatch | null }[] = []
    for (const o of offers) {
      const variant = variants.get(o.variant_id!)
      if (!variant || !ownedBySupplier(supplierId, variant.product_external_id))
        continue
      const target = degradedLevel(o.stock_quantity, policy)
      const lowers: LevelLower[] = []
      for (const item of variant.items) {
        if (item.level === null) continue
        // A hint only: lowerLevels decides again on the current level and
        // reservation under Medusa's item lock (IR-W2-217 L2).
        if (loweredLevel(item.level, item.reserved ?? 0, target) !== null)
          lowers.push({ inventory_item_id: item.inventory_item_id, target })
      }
      if (!lowers.length && o.stock_stale) continue
      decisions.push({
        lowers,
        patch: o.stock_stale ? null : { id: o.id, stock_stale: true },
      })
    }
    if (!decisions.length) return 0
    // Throws when the stock run lease is lost: nothing of this batch is written.
    await guard.beforeWrite?.()
    const failed = await lowerLevelsIsolated(deps, decisions)
    const ok = decisions.filter((_, i) => !failed.has(i))
    await commitIsolated(
      deps.store,
      ok
        .filter((d) => d.patch)
        .map((d) => ({ ...EMPTY_COMMIT(), offers: [d.patch!] })),
      deps.logger
    )
    return ok.filter((d) => d.lowers.length).length
  }

  /** Admin acknowledgement of a held feed: the next identical feed applies. */
  async function acknowledgeHold(id: string, actor: string) {
    return deps.holds.acknowledgeHold(id, actor, now().toISOString())
  }

  return { applyStock, markStale, acknowledgeHold, degradeForOutage }
}

/** Fresh evidence: newer observed time, stale flag cleared. */
function touchPatch(offer: OfferRow, observed_at: string | null): OfferPatch {
  const newer =
    observed_at !== null &&
    (!offer.stock_observed_at ||
      Date.parse(observed_at) > Date.parse(offer.stock_observed_at))
  return {
    id: offer.id,
    stock_stale: false,
    ...(newer ? { stock_observed_at: observed_at } : {}),
  }
}

/** Far-future bound: every observed offer, whatever its clock. */
const END_OF_TIME = new Date(8.64e15).toISOString()

/** Writes that put an owned variant back on its stored state (B167-04). */
function restoreWrites(
  supplierId: SupplierId,
  offer: OfferRow,
  variant: InventoryVariant | undefined
): LevelWrite[] {
  if (!variant || !offer.stock_state) return []
  if (!ownedBySupplier(supplierId, variant.product_external_id)) return []
  const writes: LevelWrite[] = []
  for (const item of variant.items) {
    let target = targetLevel(
      offer.stock_state,
      offer.stock_quantity,
      item.level
    )
    if (target === null) continue
    target = Math.max(target, item.reserved ?? 0)
    if (target !== item.level)
      writes.push({
        inventory_item_id: item.inventory_item_id,
        quantity: target,
        create: item.level === null,
      })
  }
  return writes
}

/** Offers per degrade batch: one lease check and one read/write each. */
export const DEGRADE_BATCH = 200

/** Called before each batch writes; throws to stop (lease lost). */
export type DegradeGuard = { beforeWrite?: () => Promise<void> }

/** Like writeLevelsIsolated, for the outage degrade's lowerLevels. */
async function lowerLevelsIsolated(
  deps: StockSyncDeps,
  decisions: { lowers: LevelLower[] }[]
): Promise<Set<number>> {
  const failed = new Set<number>()
  const all = decisions.flatMap((d) => d.lowers)
  if (!all.length) return failed
  try {
    await deps.inventory.lowerLevels(all)
    return failed
  } catch {
    deps.logger?.warn("supplier_stock_batch_write_failed", {
      writes: all.length,
    })
  }
  for (let i = 0; i < decisions.length; i++) {
    if (!decisions[i].lowers.length) continue
    try {
      await deps.inventory.lowerLevels(decisions[i].lowers)
    } catch {
      failed.add(i)
    }
  }
  return failed
}

async function writeLevelsIsolated(
  deps: StockSyncDeps,
  decisions: { writes: LevelWrite[] }[]
): Promise<Set<number>> {
  const failed = new Set<number>()
  const all = decisions.flatMap((d) => d.writes)
  if (!all.length) return failed
  try {
    await deps.inventory.setLevels(all)
    return failed
  } catch {
    deps.logger?.warn("supplier_stock_batch_write_failed", {
      writes: all.length,
    })
  }
  for (let i = 0; i < decisions.length; i++) {
    if (!decisions[i].writes.length) continue
    try {
      await deps.inventory.setLevels(decisions[i].writes)
    } catch {
      failed.add(i)
    }
  }
  return failed
}
