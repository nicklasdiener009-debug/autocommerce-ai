import type { ApprovalRow } from "../../../modules/lifecycle/service"
import type { LifecycleActor } from "../../research/ports"
import { evaluateCommercial } from "../../validation/commercial"
import { isFresh } from "../../validation/rules/helpers"
import { readEligibility } from "../../validation/run/run"
import type {
  SupplierVariantInput,
  ValidationInputs,
} from "../../validation/types"
import { evidenceHash } from "../evidence"
import { isLaunchReady, readiness } from "../readiness"
import {
  LAUNCH_RULES_VERSION,
  type LaunchPackage,
  type Market,
  type PackagePrice,
  type ReadinessInputs,
  type ReadinessResult,
  type StoreProfile,
} from "../types"
import { conflict, notFound } from "./errors"
import type { LaunchDeps } from "./ports"
import { loadInputs, ownPrices } from "./state"

/**
 * Launch package and launch approval (product-lifecycle.md section 7.2,
 * state 6). The package is append-only and is stored only when every
 * readiness check is `ready` and the link is eligible for the store.
 */

const STATE_VALIDATED = 5
const STATE_APPROVED = 6

/** Default lifetime of an approval request; at most 30 days (D-028). */
export const APPROVAL_DEFAULT_DAYS = 7

/** What a package is built from, collected now. */
export type LaunchEvidence = {
  store: StoreProfile
  link_id: string
  product_id: string
  validation_run_id: string | null
  eligible: boolean
  /** Why the link is not eligible for the store, or a price is unusable. */
  reasons: string[]
  prices: PackagePrice[]
  catalogue_hash: string
  readiness: ReadinessResult[]
  ready: boolean
  /** Null while the link has no finished run for the store. */
  evidence_hash: string | null
}

/**
 * Stock of every product variant: fresh and known (true), any stale (false),
 * else unknown (null). A product variant needs exactly one supplier variant.
 */
function freshness(
  inputs: ValidationInputs,
  isFreshRow: (s: SupplierVariantInput) => boolean | null
): boolean | null {
  const ids = inputs.variants.map((v) => v.id)
  if (ids.length === 0) return null
  let unknown = false
  for (const id of ids) {
    const rows = inputs.supplier_variants.filter((s) => s.variant_id === id)
    if (rows.length !== 1) {
      unknown = true
      continue
    }
    const f = isFreshRow(rows[0])
    if (f === false) return false
    if (f === null) unknown = true
  }
  return unknown ? null : true
}

export const stockFresh = (i: ValidationInputs) =>
  freshness(i, (s) => {
    if (s.stock_stale === null || s.stock_observed_at === null) return null
    return (
      s.stock_stale === false &&
      isFresh(s.stock_observed_at, i.now, i.supplier.stock_max_age_minutes)
    )
  })

export const costFresh = (i: ValidationInputs) =>
  freshness(i, (s) => {
    if (s.cost_status === null || s.cost_observed_at === null) return null
    if (s.cost_status === "stale") return false
    if (s.cost_status !== "valid") return null
    return isFresh(s.cost_observed_at, i.now, i.supplier.cost_max_age_minutes)
  })

type MarginPair = {
  variant_id: string
  market: Market
  status: string
  reasons?: string[]
  calculation: { margin_bp: string | number } | null
}

/** Pair reasons that mean the cost data is missing or unusable. */
const COST_REASON =
  /^(cost_|supplier_variant_missing$|shipping_cost_|payment_fee_)/

/**
 * Store prices with their margin; a price without a usable margin is left out.
 * Margin floor (B130-06): below the floor (`MARGIN_FLOOR_BP`, 20 %) the
 * product is not publishable; a missing cost is a breach too and is named
 * `cost_data_missing` next to `margin_unknown`.
 */
export function packagePrices(
  inputs: ValidationInputs,
  store: StoreProfile,
  reasons: string[]
): PackagePrice[] {
  const margin = evaluateCommercial(inputs).find(
    (r) => r.check_id === "commercial.margin"
  )
  const pairs = ((margin?.details as { pairs?: MarginPair[] })?.pairs ??
    []) as MarginPair[]
  const out: PackagePrice[] = []
  for (const p of ownPrices(inputs, store)) {
    const pair = pairs.find(
      (x) => x.variant_id === p.variant_id && x.market === p.market
    )
    const bp = pair?.calculation ? Number(pair.calculation.margin_bp) : NaN
    if (!Number.isInteger(bp)) {
      reasons.push("margin_unknown")
      if (!pair || (pair.reasons ?? []).some((r) => COST_REASON.test(r)))
        reasons.push("cost_data_missing")
      continue
    }
    // Each store price meets the margin rule by itself (D-032 item 1).
    if (pair!.status === "failed") reasons.push("margin_below_threshold")
    out.push({ ...p, margin_bp: bp })
  }
  return out
}

/** Collects everything a package holds, as it is now. Never writes. */
export async function collectEvidence(
  deps: LaunchDeps,
  link_id: string,
  store_id: string
): Promise<LaunchEvidence> {
  const store = await deps.stores.getStore(store_id)
  const eligibility = await readEligibility(deps.validation, link_id, store.id)
  const { raw, inputs } = await loadInputs(deps, link_id, store)
  const problems = await deps.inspectStore(store.id)
  const reasons: string[] = [...eligibility.reasons]
  const prices = packagePrices(inputs, store, reasons)
  const shipping = [...new Set(inputs.shipping_options.map((o) => o.market))]
  const readinessInputs: ReadinessInputs = {
    store,
    store_setup_ok: problems.length === 0,
    variant_ids: inputs.variants.map((v) => v.id),
    markets: [store.market],
    prices,
    stock_fresh: stockFresh(inputs),
    cost_fresh: costFresh(inputs),
    shipping_option_markets: shipping,
    open_duplicate_matches: inputs.open_match_ids.length,
  }
  const results = readiness(readinessInputs)
  const run_id = eligibility.latest_run?.id ?? null
  const unique = [...new Set(reasons)].sort()
  return {
    store,
    link_id,
    product_id: raw.link.product_id as string,
    validation_run_id: run_id,
    eligible: eligibility.eligible && unique.length === 0,
    reasons: unique,
    prices,
    catalogue_hash: inputs.catalogue_hash,
    readiness: results,
    ready: isLaunchReady(results),
    evidence_hash: run_id
      ? evidenceHash({
          link_id,
          store_id: store.id,
          validation_run_id: run_id,
          prices,
          catalogue_hash: inputs.catalogue_hash,
        })
      : null,
  }
}

/** Refuses (409 `not_ready`) unless the evidence may be submitted. */
export function requireReady(e: LaunchEvidence): asserts e is LaunchEvidence & {
  evidence_hash: string
  validation_run_id: string
} {
  if (!e.ready || !e.eligible || !e.evidence_hash || !e.validation_run_id)
    throw conflict("not_ready", "the product is not ready for this store", {
      readiness: e.readiness,
      eligible: e.eligible,
      reasons: e.reasons,
    })
}

/** Builds and stores a package (append-only). */
export async function buildPackage(
  deps: LaunchDeps,
  input: { link_id: string; store_id: string },
  actor: LifecycleActor
): Promise<LaunchPackage> {
  const e = await collectEvidence(deps, input.link_id, input.store_id)
  requireReady(e)
  return deps.stores.insertLaunchPackage({
    link_id: e.link_id,
    product_id: e.product_id,
    store_id: e.store.id,
    validation_run_id: e.validation_run_id,
    prices: e.prices,
    catalogue_hash: e.catalogue_hash,
    readiness: e.readiness,
    evidence_hash: e.evidence_hash,
    created_by: actor.actor_id,
  })
}

/**
 * The package, or 404. With `store_id` (every admin by-id route, contract 12)
 * a package of another store is 404 too, so its existence is not disclosed.
 */
export async function getPackage(
  deps: LaunchDeps,
  package_id: string,
  store_id?: string
): Promise<LaunchPackage> {
  const pkg = await deps.stores.getLaunchPackage(package_id)
  if (!pkg || (store_id !== undefined && pkg.store_id !== store_id))
    throw notFound("package")
  return pkg
}

/** What an approval of a package is bound to. */
export const approvalBinding = (
  pkg: Pick<LaunchPackage, "id" | "product_id" | "store_id">,
  subject_type: "launch" | "publication"
) => ({
  subject_type,
  // A launch approval per package; a publication approval per product and store.
  subject_id: subject_type === "launch" ? pkg.id : pkg.product_id,
  store_id: pkg.store_id,
})

/**
 * Requests a `launch` or `publication` approval for a package. Any admin
 * actor, an agent included, may request; only the decision route grants.
 */
export async function requestPackageApproval(
  deps: LaunchDeps,
  package_id: string,
  subject_type: "launch" | "publication",
  actor: LifecycleActor,
  expires_at?: string,
  store_id?: string
): Promise<ApprovalRow> {
  const pkg = await getPackage(deps, package_id, store_id)
  const now = deps.now()
  return deps.lifecycle.requestApproval({
    ...approvalBinding(pkg, subject_type),
    validation_run_id: pkg.validation_run_id,
    actor,
    expires_at:
      expires_at ??
      new Date(
        now.getTime() + APPROVAL_DEFAULT_DAYS * 24 * 3600 * 1000
      ).toISOString(),
    evidence_snapshot_hash: pkg.evidence_hash,
  })
}

/**
 * Refuses (409) unless the approval is approved, unexpired, unused and bound
 * to this subject, store and evidence; the code says which part fails.
 * Never writes.
 */
export async function checkApproval(
  deps: LaunchDeps,
  approval_id: string,
  binding: ReturnType<typeof approvalBinding>,
  current_hash: string
): Promise<ApprovalRow> {
  const a = await deps.lifecycle.getApproval(approval_id)
  if (!a) throw notFound("approval")
  const now = deps.now()
  if (
    a.subject_type !== binding.subject_type ||
    a.subject_id !== binding.subject_id
  )
    throw conflict(
      "approval_subject_mismatch",
      "approval is for another subject"
    )
  if ((a.store_id ?? null) !== binding.store_id)
    throw conflict("approval_store_mismatch", "approval is for another store")
  if (a.consumed_at)
    throw conflict(
      "approval_already_consumed",
      "approval has already been used"
    )
  if (a.decision === "rejected")
    throw conflict("approval_rejected", "approval was rejected")
  if (a.decision === "expired" || a.expires_at.getTime() <= now.getTime())
    throw conflict("approval_expired", "approval has expired")
  if (a.decision !== "approved")
    throw conflict("approval_not_decided", "approval is not approved yet")
  if (a.evidence_snapshot_hash !== current_hash)
    throw conflict(
      "approval_evidence_changed",
      "the evidence changed after the approval; build a new package"
    )
  if (
    !(await deps.lifecycle.isApprovalValid(
      approval_id,
      binding,
      current_hash,
      now
    ))
  )
    throw conflict("approval_invalid", "approval is not valid")
  return a
}

/**
 * The package's evidence recomputed now. Refuses (409 `package_outdated`)
 * when it no longer matches the package, and `not_ready` when the product
 * is no longer ready or eligible.
 */
export async function currentEvidence(
  deps: LaunchDeps,
  pkg: LaunchPackage
): Promise<LaunchEvidence & { evidence_hash: string }> {
  const e = await collectEvidence(deps, pkg.link_id, pkg.store_id)
  requireReady(e)
  if (e.evidence_hash !== pkg.evidence_hash)
    throw conflict(
      "package_outdated",
      "prices, content or validation changed since the package was built; build a new package",
      { reasons: e.reasons }
    )
  return e
}

/**
 * Accepts a decided launch approval: re-reads it `FOR SHARE` through
 * `consumeApproval` with the recomputed evidence, then moves 5 → 6
 * (evidence_ref = package ID). A record already in 6 or 7 stays there.
 */
export async function acceptLaunch(
  deps: LaunchDeps,
  package_id: string,
  approval_id: string,
  actor: LifecycleActor,
  store_id?: string
): Promise<{ package: LaunchPackage; transition: { from: 5; to: 6 } | null }> {
  const pkg = await getPackage(deps, package_id, store_id)
  const e = await currentEvidence(deps, pkg)
  const binding = approvalBinding(pkg, "launch")
  await checkApproval(deps, approval_id, binding, e.evidence_hash)
  await deps.lifecycle.consumeApproval(
    approval_id,
    binding,
    async () => e.evidence_hash,
    async () => null
  )
  const state = await deps.lifecycle.currentState(pkg.link_id)
  if (state !== null && state >= STATE_APPROVED)
    return { package: pkg, transition: null }
  if (state !== STATE_VALIDATED)
    throw conflict("gate_not_met", "the record is not in state 5")
  await deps.lifecycle.recordTransition({
    link_id: pkg.link_id,
    product_id: pkg.product_id,
    store_id: pkg.store_id,
    from: STATE_VALIDATED,
    to: STATE_APPROVED,
    actor,
    evidence_ref: pkg.id,
    rule_version: LAUNCH_RULES_VERSION,
  })
  return { package: pkg, transition: { from: 5, to: 6 } }
}

/** A valid launch approval for the package, or 409 `launch_not_approved`. */
export async function requireLaunchApproval(
  deps: LaunchDeps,
  pkg: LaunchPackage,
  current_hash: string
): Promise<string> {
  const binding = approvalBinding(pkg, "launch")
  const { approvals } = await deps.lifecycle.listApprovals(
    { subject_type: "launch", subject_id: pkg.id, decision: "approved" },
    { limit: 100 },
    deps.now()
  )
  for (const a of approvals)
    if (
      await deps.lifecycle.isApprovalValid(
        a.id,
        binding,
        current_hash,
        deps.now()
      )
    )
      return a.id
  throw conflict(
    "launch_not_approved",
    "the package has no valid launch approval"
  )
}
