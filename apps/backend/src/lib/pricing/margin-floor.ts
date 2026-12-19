import { D030_MIN_CONTRIBUTION_MARGIN_BP } from "./rules"

/**
 * Margin floor (B130-06, decision 2026-12-12 on the B122-06 proposal): one
 * global minimum contribution margin of 2000 bp (20 %) of the net price
 * excluding VAT, as D-030. No category overrides at launch; a rule set may be
 * stricter, never looser. A missing cost counts as a breach (never assumed
 * fine, never 0). Changing this value needs an owner decision.
 */
export const MARGIN_FLOOR_BP = D030_MIN_CONTRIBUTION_MARGIN_BP

/** The floor that applies: the global floor or a stricter rule set value. */
export function effectiveFloorBp(rule_set_bp?: number | null): number {
  return typeof rule_set_bp === "number" && Number.isInteger(rule_set_bp)
    ? Math.max(MARGIN_FLOOR_BP, rule_set_bp)
    : MARGIN_FLOOR_BP
}

/**
 * Net unit price of a cart line after its promotion adjustments, in minor
 * units, rounded DOWN, so splitting a line discount over the units can only
 * lower the price the margin is checked at (never lets a breach pass).
 */
export function netUnitPriceMinor(
  unit_price: number,
  quantity: number,
  discount: number
): number {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return 0
  const total = unit_price * quantity - discount
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.floor(total / quantity)
}

/**
 * VAT-inclusive unit price for the contribution formula. A price stated
 * without VAT is grossed up, rounded DOWN (the lower price is the stricter
 * check).
 */
export function grossUnitPriceMinor(
  unit_price: number,
  tax_inclusive: boolean,
  vat_bp: number
): number {
  if (tax_inclusive) return unit_price
  return Math.floor((unit_price * (10000 + vat_bp)) / 10000)
}
