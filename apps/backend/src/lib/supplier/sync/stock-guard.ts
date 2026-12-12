import { createHash } from "node:crypto"
import type { SupplierId } from "../contract"
import {
  DEFAULT_STOCK_MASS_ZERO_MIN_SKUS,
  DEFAULT_STOCK_MASS_ZERO_THRESHOLD_BP,
  type OfferRow,
  type StockHoldResolution,
  type StockHoldRow,
  type StockSyncDeps,
  type SupplierSettings,
} from "./ports"

/**
 * stock_mass_zero guard (B130-08, lead decision 23:50Z 12 Dec). A supplier
 * stock sync that would set more than a configured share (default 80 %) of
 * the supplier's in-stock SKUs to zero, and at least a minimum number of
 * them (default 10), is not applied: the last known stock stays, a hold
 * (the `stock_mass_zero` alert) is opened, and the same feed applies only
 * after an admin acknowledges the hold or when a second, later run sends
 * the same zeroing set again. Pure helpers plus one gate per apply call.
 */

/** In stock as last stored: `in_stock` with a positive quantity. */
export const wasInStock = (
  o: Pick<OfferRow, "stock_state" | "stock_quantity">
) => o.stock_state === "in_stock" && (o.stock_quantity ?? 0) > 0

/** `zero` of `previous` in-stock SKUs is a mass zero (strictly more than the share). */
export function isMassZero(
  zero: number,
  previous: number,
  thresholdBp: number,
  minSkus: number
): boolean {
  return zero >= minSkus && zero * 10_000 > thresholdBp * previous
}

/** Order-independent fingerprint of the SKU set a feed would zero. */
export function holdFingerprint(externalVariantIds: string[]): string {
  return createHash("sha256")
    .update([...new Set(externalVariantIds)].sort().join("\n"), "utf8")
    .digest("hex")
}

export function guardSettings(supplier: SupplierSettings) {
  return {
    threshold_bp:
      supplier.mapping.stock_mass_zero_threshold_bp ??
      DEFAULT_STOCK_MASS_ZERO_THRESHOLD_BP,
    min_skus:
      supplier.mapping.stock_mass_zero_min_skus ??
      DEFAULT_STOCK_MASS_ZERO_MIN_SKUS,
  }
}

export type GateResult =
  | { hold: true; hold_row: StockHoldRow; created: boolean }
  | {
      hold: false
      /** Close this hold once the feed was applied. */
      close?: { id: string; resolution: StockHoldResolution }
    }

/**
 * Decides whether one apply call may write. `zeroIds` are the SKUs, stored
 * as in stock, that this call would set to a zero level.
 */
export async function massZeroGate(
  deps: Pick<StockSyncDeps, "store" | "holds" | "logger">,
  supplier: SupplierSettings,
  zeroIds: string[],
  opts: { run_id: string; full: boolean }
): Promise<GateResult> {
  const supplierId: SupplierId = supplier.id
  const { threshold_bp, min_skus } = guardSettings(supplier)
  const candidate = zeroIds.length >= min_skus
  if (!candidate && !opts.full) return { hold: false }
  const active = await deps.holds.getActiveHold(supplierId)
  if (candidate) {
    const previous = (await deps.store.listOffers(supplierId)).filter(
      wasInStock
    ).length
    if (isMassZero(zeroIds.length, previous, threshold_bp, min_skus)) {
      const fingerprint = holdFingerprint(zeroIds)
      if (active && active.fingerprint === fingerprint) {
        if (active.status === "acknowledged")
          return {
            hold: false,
            close: { id: active.id, resolution: "applied_after_ack" },
          }
        // A second, later run with the same zeroing set confirms the feed.
        // A retry of the same run is not a second feed.
        if (active.run_id !== opts.run_id)
          return {
            hold: false,
            close: { id: active.id, resolution: "applied_repeat_feed" },
          }
        return { hold: true, hold_row: active, created: false }
      }
      const { hold, created } = await deps.holds.openHold({
        supplier_id: supplierId,
        fingerprint,
        run_id: opts.run_id,
        previously_in_stock: previous,
        would_zero: zeroIds.length,
        threshold_bp,
        min_skus,
      })
      if (created)
        deps.logger?.warn("supplier_stock_mass_zero_held", {
          supplier: supplierId,
          run: opts.run_id,
          hold: hold.id,
          previously_in_stock: previous,
          would_zero: zeroIds.length,
          threshold_bp,
        })
      return { hold: true, hold_row: hold, created }
    }
  }
  // A later complete snapshot that is not a mass zero shows the supplier's
  // real state again: an older hold no longer describes it.
  if (active && opts.full && active.run_id !== opts.run_id) {
    await deps.holds.closeHold(active.id, "superseded", opts.run_id)
    deps.logger?.info("supplier_stock_mass_zero_superseded", {
      supplier: supplierId,
      run: opts.run_id,
      hold: active.id,
    })
  }
  return { hold: false }
}
