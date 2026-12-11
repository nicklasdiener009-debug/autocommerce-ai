import { changeBp } from "../../supplier/sync/cost"
import {
  VALIDATION_RULES_VERSION,
  type ValidationDependencies,
  type ValidationInputs,
} from "../types"
import { attestationsHash, costInputsHash, setupHash } from "./hash"

/**
 * What a run depends on and when it stops counting (product-lifecycle.md
 * section 7.1, "Expiry"). Pure; also used by the expiry task.
 */

export function buildDependencies(i: ValidationInputs): ValidationDependencies {
  return {
    rule_version: VALIDATION_RULES_VERSION,
    link_content_hash: i.link.content_hash,
    catalogue_hash: i.catalogue_hash,
    price_hash: i.price_hash,
    cost_inputs_hash: costInputsHash(i.cost_inputs),
    attestations_hash: attestationsHash(i.attestations, i.catalogue_hash),
    setup_hash: setupHash(i),
    supplier_active: i.supplier.status === "active",
    // Either mark of the import counts (`data.not_quarantined`).
    quarantined:
      (i.link.quarantine?.length ?? 0) > 0 ||
      i.link.last_result === "quarantined",
    // No score is not a clearance, so it counts as disqualified.
    research_disqualified:
      i.research === null || i.research.disqualifiers.length > 0,
    cost_threshold_bp: i.supplier.price_alert_threshold_bp,
    sellable: Object.fromEntries(
      i.supplier_variants.map((v) => [
        v.external_variant_id,
        v.stock_state === "in_stock",
      ])
    ),
    costs: Object.fromEntries(
      i.supplier_variants.map((v) => [
        v.external_variant_id,
        v.cost && { ...v.cost, includes_vat: v.cost_includes_vat },
      ])
    ),
  }
}

export type DependencyChange =
  | "rule_version_changed"
  | "supplier_content_changed"
  | "catalogue_changed"
  | "prices_changed"
  | "entered_costs_changed"
  | "attestations_changed"
  | "setup_changed"
  | "supplier_inactive"
  | "quarantined"
  | "research_changed"
  | "cost_threshold_changed"
  | "sellability_changed"
  | "supplier_cost_changed"

type Cost = ValidationDependencies["costs"][string]

/** Section 7.1: strictly more than the threshold, or another currency or VAT basis. */
function costChanged(
  stored: Cost | undefined,
  current: Cost | undefined,
  threshold_bp: number
): boolean {
  if (!stored || !current) return (stored ?? null) !== (current ?? null)
  if (
    stored.currency !== current.currency ||
    stored.includes_vat !== current.includes_vat
  )
    return true
  if (stored.amount_minor === current.amount_minor) return false
  // No percentage exists from zero: any change counts.
  if (BigInt(stored.amount_minor) === 0n) return true
  const bp = BigInt(changeBp(stored.amount_minor, current.amount_minor))
  return (bp < 0n ? -bp : bp) > BigInt(threshold_bp)
}

const keysOf = (a: object, b: object) => [
  ...new Set([...Object.keys(a), ...Object.keys(b)]),
]

/** Why a run with `stored` dependencies no longer holds; empty when it does. */
export function dependencyChanges(
  stored: ValidationDependencies,
  current: ValidationDependencies
): DependencyChange[] {
  const out: DependencyChange[] = []
  const check = (changed: boolean, reason: DependencyChange) => {
    if (changed) out.push(reason)
  }
  check(stored.rule_version !== current.rule_version, "rule_version_changed")
  check(
    stored.link_content_hash !== current.link_content_hash,
    "supplier_content_changed"
  )
  check(stored.catalogue_hash !== current.catalogue_hash, "catalogue_changed")
  check(stored.price_hash !== current.price_hash, "prices_changed")
  check(
    stored.cost_inputs_hash !== current.cost_inputs_hash,
    "entered_costs_changed"
  )
  // Other content has its own decisions; `catalogue_changed` already says so.
  check(
    stored.catalogue_hash === current.catalogue_hash &&
      stored.attestations_hash !== current.attestations_hash,
    "attestations_changed"
  )
  check(stored.setup_hash !== current.setup_hash, "setup_changed")
  check(!current.supplier_active, "supplier_inactive")
  check(current.quarantined, "quarantined")
  check(
    stored.research_disqualified !== current.research_disqualified,
    "research_changed"
  )
  check(
    stored.cost_threshold_bp !== current.cost_threshold_bp,
    "cost_threshold_changed"
  )
  check(
    keysOf(stored.sellable, current.sellable).some(
      (k) => stored.sellable[k] !== current.sellable[k]
    ),
    "sellability_changed"
  )
  check(
    keysOf(stored.costs, current.costs).some((k) =>
      costChanged(stored.costs[k], current.costs[k], stored.cost_threshold_bp)
    ),
    "supplier_cost_changed"
  )
  return out
}
