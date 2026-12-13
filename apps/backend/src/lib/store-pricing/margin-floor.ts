import { evaluateCostModel } from "../pricing/cost-model"
import {
  effectiveFloorBp,
  grossUnitPriceMinor,
  netUnitPriceMinor,
} from "../pricing/margin-floor"
import { marginAt, type ProposalInputs } from "../../modules/pricing/rules"
import { PricingError } from "../../modules/pricing/errors"
import type { FloorLine } from "./price-floor"

/**
 * Margin floor at checkout start (B130-06). In a store cart every line, at
 * its net unit price after promotions, must keep at least the margin floor
 * (20 % contribution, D-030; a stricter store rule set wins) on the store's
 * own cost data: the supplier offer cost and the store's cost profile
 * (cost-v1 components, payment fee schedule, D-021 test VAT), the same data
 * pricing proposals and pricing alerts use. Contribution is on the net price
 * excluding VAT; shipping the customer pays is not counted as revenue and
 * shipping discounts stay refused by the P7 check. A line whose cost data is
 * missing, incomplete or cannot be read is a breach: no order below the floor
 * and no order on an unknown margin.
 */

/**
 * `tax_inclusive` is Medusa's `is_tax_inclusive`; store prices are
 * VAT-inclusive, and an unknown flag is read as inclusive, which counts the
 * whole price as gross and so can only make the check stricter.
 */
export type MarginLine = FloorLine

export type MarginFloorRefusal = {
  reason: "below_margin_floor" | "cost_data_missing"
  variant_id: string
  /** Why the cost data is unusable (`cost_data_missing` only). */
  code: string | null
  margin_bp: number | null
  floor_bp: number
}

/** Server-side cost inputs of one variant for the cart's store. */
export type DeriveInputs = (variant_id: string) => Promise<ProposalInputs>

/** Pure check of one line against already derived inputs. */
export function evaluateLineMargin(
  line: MarginLine,
  inputs: ProposalInputs,
  now: Date
): MarginFloorRefusal | null {
  const floor_bp = effectiveFloorBp(inputs.rule_set?.min_contribution_margin_bp)
  const refuse = (
    reason: MarginFloorRefusal["reason"],
    code: string | null,
    margin_bp: number | null
  ): MarginFloorRefusal => ({
    reason,
    variant_id: line.variant_id,
    code,
    margin_bp,
    floor_bp,
  })
  const cost = evaluateCostModel(inputs.cost_model)
  if (cost.status === "incomplete")
    return refuse("cost_data_missing", "cost_incomplete", null)
  const discount = line.adjustments.reduce((s, a) => s + a, 0)
  const net = netUnitPriceMinor(line.unit_price, line.quantity, discount)
  const gross = grossUnitPriceMinor(
    net,
    line.tax_inclusive !== false,
    inputs.evidence.vat_bp
  )
  if (gross <= 0) return refuse("below_margin_floor", null, null)
  const { margin_bp } = marginAt(inputs, gross, now)
  if (margin_bp === null)
    return refuse("cost_data_missing", "margin_unknown", null)
  if (margin_bp < floor_bp) return refuse("below_margin_floor", null, margin_bp)
  return null
}

/**
 * Checks every line; the first breach wins, in line order. Inputs are derived
 * once per variant. A PricingError from the cost source (no offer, no valid
 * cost, no cost profile, inactive supplier, ...) is a `cost_data_missing`
 * breach; any other error propagates (the route fails closed).
 */
export async function evaluateMarginFloor(
  lines: readonly MarginLine[],
  derive: DeriveInputs,
  now: Date
): Promise<MarginFloorRefusal | null> {
  const cache = new Map<string, ProposalInputs | PricingError>()
  for (const line of lines) {
    let got = cache.get(line.variant_id)
    if (got === undefined) {
      try {
        got = await derive(line.variant_id)
      } catch (e) {
        if (!(e instanceof PricingError)) throw e
        got = e
      }
      cache.set(line.variant_id, got)
    }
    if (got instanceof PricingError)
      return {
        reason: "cost_data_missing",
        variant_id: line.variant_id,
        code: got.code,
        margin_bp: null,
        floor_bp: effectiveFloorBp(),
      }
    const refusal = evaluateLineMargin(line, got, now)
    if (refusal) return refusal
  }
  return null
}
