import {
  EXTERNAL_RECORD_ID,
  type ApplyResult,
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
  selectNewest,
  setResult,
  type Candidate,
} from "./batch"
import { freshness, isoOrNull, toStored, type OrderKey } from "./ordering"
import {
  DEFAULT_STOCK_MAX_AGE_MINUTES,
  SyncError,
  type LevelWrite,
  type OfferCommit,
  type OfferPatch,
  type OfferRow,
  type StockSyncDeps,
} from "./ports"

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

export type StockApplyOptions = Parameters<StockSync["applyStock"]>[2] & {
  /** Feed generation time; required when the supplier orders by `feed_timestamp`. */
  feed_generated_at?: string
  /** Run start time for `arrival` ordering (defaults to each `observed_at`). */
  run_started_at?: string
}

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
  if (obs.supplier_id !== supplierId) return { ok: false, code: "supplier_mismatch" }
  if (typeof obs.external_variant_id !== "string" || !EXTERNAL_RECORD_ID.test(obs.external_variant_id)) {
    return { ok: false, code: "invalid_identifier" }
  }
  if (!STOCK_STATES.includes(obs.stock_state)) return { ok: false, code: "invalid_state" }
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
    if (typeof q !== "number" || !Number.isInteger(q) || q < 0 || q > MAX_QUANTITY) {
      return { ok: false, code: "invalid_quantity" }
    }
    quantity = q
  }
  if (obs.stock_state === "out_of_stock" && quantity !== null && quantity > 0) {
    return { ok: false, code: "conflicting_stock" }
  }
  // `in_stock` without a quantity is treated as unknown: no invented number.
  const state: StockState =
    obs.stock_state === "in_stock" && quantity === null ? "unknown" : obs.stock_state
  return { ok: true, value: { state, quantity, observed_at, source_updated_at } }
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

type Decision = {
  cand: Candidate<{ obs: StockObservation; v: ValidStock }>
  offer: OfferRow
  kind: "apply" | "touch"
  writes: LevelWrite[]
  patch: OfferPatch
  stateChanged: boolean
}

export function createStockSync(deps: StockSyncDeps): StockSync & {
  applyStock(
    supplierId: SupplierId,
    observations: StockObservation[],
    opts: StockApplyOptions
  ): Promise<ApplyResult[]>
} {
  const now = deps.now ?? (() => new Date())

  async function applyStock(
    supplierId: SupplierId,
    observations: StockObservation[],
    opts: StockApplyOptions
  ): Promise<ApplyResult[]> {
    const supplier = await deps.suppliers.getSupplier(supplierId)
    if (!supplier) throw new SyncError("supplier_not_found", "supplier not registered")
    const full = opts.mode === "full_reconciliation"
    if (full && !(supplier.capabilities.stock_full_snapshot && opts.complete_snapshot)) {
      // Reconciliation from a feed that is not a complete snapshot would
      // mark real offers unknown: refuse before any write.
      throw new SyncError("full_reconciliation_not_allowed", "stock feed is not a complete snapshot")
    }
    if (!observations.length && !supplier.mapping.empty_feed_valid) {
      // Never "everything is gone": an empty feed changes nothing.
      throw new SyncError("empty_feed", "empty stock feed")
    }
    const mode = supplier.mapping.ordering
    const at = now()
    const results: ApplyResult[] = new Array(observations.length)

    // 1. Validate and key every observation.
    const cands: Candidate<{ obs: StockObservation; v: ValidStock }>[] = []
    observations.forEach((obs, index) => {
      const id = typeof obs?.external_variant_id === "string" ? obs.external_variant_id : ""
      const valid = validateStock(supplierId, obs)
      if (!valid.ok) return setResult(results, index, id, "rejected", valid.code)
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
        for (const c of cands) setResult(results, c.index, c.obs.obs.external_variant_id, "stale_update", "stale_run")
        return results
      }
    }

    // 3. One winner per variant; links; offers.
    const groups = groupBy(cands, (c) => c.obs.obs.external_variant_id)
    const ids = [...groups.keys()]
    const links = ids.length ? await deps.links.findVariantLinks(supplierId, ids) : []
    const linkById = new Map(links.filter((l) => l.variant_id).map((l) => [l.external_variant_id, l]))
    const linkedIds = ids.filter((id) => linkById.has(id))
    for (const id of ids) {
      if (!linkById.has(id)) {
        for (const c of groups.get(id)!) setResult(results, c.index, id, "not_linked")
      }
    }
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

    const toApply: { cand: Decision["cand"]; offer: OfferRow }[] = []
    const touches: Decision[] = []
    for (const id of linkedIds) {
      const offer = offerById.get(id)
      const sel = selectNewest(groups.get(id)!)
      if (!offer) {
        for (const c of groups.get(id)!) setResult(results, c.index, id, "failed", "offer_missing")
        continue
      }
      for (const c of sel.duplicates) setResult(results, c.index, id, "unchanged", "duplicate_in_batch")
      for (const c of sel.superseded) setResult(results, c.index, id, "stale_update", "superseded_in_batch")
      const w = sel.winner
      const f = freshness(mode, w.key, { sequence: offer.stock_source_sequence, at: offer.stock_order_at })
      if (f === "older") {
        setResult(results, w.index, id, "stale_update")
        continue
      }
      if (f === "equal") {
        const same = payloadText({ s: offer.stock_state, q: offer.stock_quantity }) === w.payload
        touches.push({
          cand: w,
          offer,
          kind: "touch",
          writes: [],
          patch: touchPatch(offer, w.obs.v),
          stateChanged: false,
        })
        setResult(results, w.index, id, "unchanged", same ? undefined : "order_key_equal_conflict")
        continue
      }
      toApply.push({ cand: w, offer })
    }

    // 4. Medusa variants: ownership, inventory items, current levels.
    const variantIds = [...new Set(toApply.map((t) => t.offer.variant_id!))]
    const variants = variantIds.length ? await deps.inventory.loadVariants(variantIds) : new Map()
    const decisions: Decision[] = []
    for (const { cand, offer } of toApply) {
      const id = offer.external_variant_id
      const variant = variants.get(offer.variant_id!)
      if (!variant) {
        setResult(results, cand.index, id, "not_linked", "variant_missing")
        continue
      }
      if (!variant.product_external_id?.startsWith(`${supplierId}:`)) {
        // Seed, admin and other sources' products are never touched.
        setResult(results, cand.index, id, "rejected", "not_owned")
        continue
      }
      if (!variant.items.length) {
        setResult(results, cand.index, id, "rejected", "no_inventory_item")
        continue
      }
      const v = cand.obs.v
      const writes: LevelWrite[] = []
      for (const item of variant.items) {
        const target = targetLevel(v.state, v.quantity, item.level)
        if (target !== null && target !== item.level) {
          writes.push({ inventory_item_id: item.inventory_item_id, quantity: target, create: item.level === null })
        }
      }
      const stateChanged = offer.stock_state !== v.state || offer.stock_quantity !== v.quantity
      decisions.push({
        cand,
        offer,
        kind: "apply",
        writes,
        stateChanged,
        patch: {
          ...touchPatch(offer, v),
          ...orderPatch(cand.key),
          stock_state: v.state,
          stock_quantity: v.quantity,
          stock_source_updated_at: v.source_updated_at,
          stock_source_sequence: cand.obs.obs.source_sequence ?? null,
          stock_run_id: opts.run_id,
        },
      })
    }

    // 5. Medusa first, then the offer: a failed offer write is re-applied
    //    idempotently by the next run; a failed level write leaves no trace.
    const failedLevels = await writeLevelsIsolated(deps, decisions)
    const committed = [...touches, ...decisions.filter((_, i) => !failedLevels.has(i))]
    for (const i of failedLevels) {
      const d = decisions[i]
      setResult(results, d.cand.index, d.offer.external_variant_id, "failed", "inventory_write_failed")
    }
    const failedCommits = await commitIsolated(
      deps.store,
      committed.map((d) => ({ ...EMPTY_COMMIT(), offers: [d.patch] })),
      deps.logger
    )
    committed.forEach((d, i) => {
      const id = d.offer.external_variant_id
      if (failedCommits.has(i)) {
        setResult(results, d.cand.index, id, "failed", "offer_write_failed")
      } else if (d.kind === "apply") {
        const changed = d.stateChanged || d.writes.length > 0
        setResult(results, d.cand.index, id, changed ? "applied" : "unchanged")
      }
    })

    // 6. Full reconciliation: offers absent from a complete snapshot become
    //    unknown (never 0; the Medusa level is left as it is).
    if (full) {
      const present = new Set(
        observations.map((o) => (typeof o?.external_variant_id === "string" ? o.external_variant_id : ""))
      )
      const absent = (await deps.store.listOffers(supplierId)).filter(
        (o) => !present.has(o.external_variant_id) && o.stock_state !== null && o.stock_state !== "unknown"
      )
      const commits: OfferCommit[] = absent.map((o) => ({
        ...EMPTY_COMMIT(),
        offers: [{ id: o.id, stock_state: "unknown", stock_quantity: null, stock_run_id: opts.run_id }],
      }))
      const failed = await commitIsolated(deps.store, commits, deps.logger)
      absent.forEach((o, i) =>
        results.push(
          failed.has(i)
            ? { external_variant_id: o.external_variant_id, outcome: "failed", code: "offer_write_failed" }
            : { external_variant_id: o.external_variant_id, outcome: "applied", code: "absent_from_snapshot" }
        )
      )
    }
    deps.logger?.info("supplier_stock_applied", { observations: observations.length, run: opts.run_id })
    return results
  }

  async function markStale(supplierId: SupplierId, at: Date): Promise<number> {
    const supplier = await deps.suppliers.getSupplier(supplierId)
    if (!supplier) throw new SyncError("supplier_not_found", "supplier not registered")
    const minutes = supplier.mapping.stock_max_age_minutes ?? DEFAULT_STOCK_MAX_AGE_MINUTES
    const before = new Date(at.getTime() - minutes * 60_000).toISOString()
    const stale = (await deps.store.listObservedBefore(supplierId, "stock", before)).filter(
      (o) => !o.stock_stale && o.stock_observed_at !== null
    )
    // Flag only: the Medusa level and the stored state stay as they are.
    const failed = await commitIsolated(
      deps.store,
      stale.map((o) => ({ ...EMPTY_COMMIT(), offers: [{ id: o.id, stock_stale: true }] })),
      deps.logger
    )
    return stale.length - failed.size
  }

  return { applyStock, markStale }
}

function orderPatch(key: OrderKey): Partial<OfferRow> {
  const s = toStored(key)
  return { stock_source_sequence: s.sequence, stock_order_at: s.at }
}

/** Fresh evidence: newer observed time, stale flag cleared. */
function touchPatch(offer: OfferRow, v: ValidStock): OfferPatch {
  const newer = !offer.stock_observed_at || Date.parse(v.observed_at) > Date.parse(offer.stock_observed_at)
  return {
    id: offer.id,
    stock_stale: false,
    ...(newer ? { stock_observed_at: v.observed_at } : {}),
  }
}

async function writeLevelsIsolated(deps: StockSyncDeps, decisions: Decision[]): Promise<Set<number>> {
  const failed = new Set<number>()
  const all = decisions.flatMap((d) => d.writes)
  if (!all.length) return failed
  try {
    await deps.inventory.setLevels(all)
    return failed
  } catch {
    deps.logger?.warn("supplier_stock_batch_write_failed", { writes: all.length })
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
