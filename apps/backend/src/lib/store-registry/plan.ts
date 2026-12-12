import type { MarketDefinition } from "../markets"
import { registrySpecKey, type ProvisionSpec } from "./spec"

/**
 * Provisioning preview (commerce-operations.md 9.2): what a run would create
 * or reuse, computed from a read-only snapshot of Medusa and the registry.
 * Pure: the workflow gathers the snapshot, this decides.
 */

export type PlanResource =
  | "sales_channel"
  | "publishable_key"
  | "key_channel_link"
  | "price_list"
  | "stock_location_link"
  | "store_profile"
  | "registry_entry"
  | "region"

export type PlanStep = {
  resource: PlanResource
  action: "create" | "reuse" | "link"
  id: string | null
  detail: string
}

export type PlanProblem = { code: string; message: string }

/** Read-only facts the preview needs. Names and titles are the store_launch ones. */
export type ProvisionSnapshot = {
  channel: { id: string; is_disabled: boolean } | null
  /** Publishable keys linked to that channel (ids), and whether it is the Medusa store's default channel. */
  channel_key_ids?: string[]
  channel_is_default?: boolean
  /** The profile that already uses that channel, if any. */
  profile: {
    id: string
    market: string
    locales: string[]
    storefront_url: string
  } | null
  /** The registry entry of that profile, if any. */
  entry: { store_id: string; spec_key: string; status: string } | null
  key: { id: string; revoked: boolean; channel_ids: string[] } | null
  list: { id: string } | null
  /** The requested stock location, or every location when none is named (at most 2 needed). */
  stock_locations: { id: string }[]
  channel_location_ids: string[]
  regions: { id: string; currency_code: string; countries: string[] }[]
}

export type ProvisionPlan = {
  valid: boolean
  problems: PlanProblem[]
  steps: PlanStep[]
  initial_status: ProvisionSpec["initial_status"]
  /** True when the store already exists with this spec (a repeat run changes nothing). */
  already_provisioned: boolean
}

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join()

export function planProvisioning(
  spec: ProvisionSpec,
  markets: MarketDefinition[],
  snap: ProvisionSnapshot
): ProvisionPlan {
  const problems: PlanProblem[] = []
  const steps: PlanStep[] = []
  const step = (
    resource: PlanResource,
    existing: { id: string } | null,
    what: string
  ) =>
    steps.push({
      resource,
      action: existing ? "reuse" : "create",
      id: existing?.id ?? null,
      detail: existing ? `reuse ${what}` : `create ${what}`,
    })

  step("sales_channel", snap.channel, `sales channel "${spec.name}"`)
  if (snap.channel?.is_disabled)
    problems.push({
      code: "channel_disabled",
      message: "the sales channel with this name is disabled",
    })

  if (snap.channel) {
    const foreign = (snap.channel_key_ids ?? []).filter(
      (k) => k !== snap.key?.id
    )
    if (foreign.length || snap.channel_is_default)
      problems.push({
        code: "channel_shared",
        message:
          "the sales channel with this name is used by other publishable keys or is the default channel",
      })
  }

  if (snap.key?.revoked)
    problems.push({
      code: "key_revoked",
      message: "the publishable key of this store is revoked",
    })
  step(
    "publishable_key",
    snap.key,
    "publishable key linked to this channel only"
  )
  if (snap.key && snap.channel) {
    const others = snap.key.channel_ids.filter((c) => c !== snap.channel!.id)
    if (others.length)
      problems.push({
        code: "key_shared",
        message: "the publishable key is linked to another sales channel",
      })
  }
  if (
    !snap.key ||
    !snap.channel ||
    !snap.key.channel_ids.includes(snap.channel.id)
  )
    steps.push({
      resource: "key_channel_link",
      action: "link",
      id: null,
      detail: "link key to channel",
    })

  step(
    "price_list",
    snap.list,
    "override price list with rule sales_channel_id = channel"
  )

  if (
    spec.stock_location_id &&
    !snap.stock_locations.some((l) => l.id === spec.stock_location_id)
  )
    problems.push({
      code: "stock_location_not_found",
      message: "stock location not found",
    })
  else if (!spec.stock_location_id && snap.stock_locations.length !== 1)
    problems.push({
      code: "stock_location_required",
      message: snap.stock_locations.length
        ? "several stock locations exist; name stock_location_id"
        : "no stock location exists",
    })
  else {
    const loc = spec.stock_location_id ?? snap.stock_locations[0].id
    steps.push(
      snap.channel_location_ids.includes(loc)
        ? {
            resource: "stock_location_link",
            action: "reuse",
            id: loc,
            detail: "channel already linked to stock location",
          }
        : {
            resource: "stock_location_link",
            action: "link",
            id: loc,
            detail: "link channel to stock location",
          }
    )
  }

  // Regions are shared Medusa setup; provisioning uses them and never creates one.
  for (const m of markets)
    for (const country of m.countries) {
      const region = snap.regions.find(
        (r) =>
          r.currency_code.toLowerCase() === m.currency &&
          r.countries.map((c) => c.toLowerCase()).includes(country)
      )
      if (region)
        steps.push({
          resource: "region",
          action: "reuse",
          id: region.id,
          detail: `region serving ${country} in ${m.currency}`,
        })
      else
        problems.push({
          code: "region_missing",
          message: `no ${m.currency} region serves ${country}`,
        })
    }

  let already = false
  if (snap.profile) {
    const same =
      snap.profile.market === spec.markets[0] &&
      snap.profile.storefront_url === spec.storefront_url &&
      sameSet(snap.profile.locales, spec.languages)
    if (!same)
      problems.push({
        code: "store_exists",
        message: "a store with this name exists with other settings",
      })
    steps.push({
      resource: "store_profile",
      action: "reuse",
      id: snap.profile.id,
      detail: "reuse store profile",
    })
    if (snap.entry) {
      if (snap.entry.spec_key !== registrySpecKey(spec))
        problems.push({
          code: "store_exists",
          message: "the registry entry of this store has other settings",
        })
      else already = same
      steps.push({
        resource: "registry_entry",
        action: "reuse",
        id: snap.entry.store_id,
        detail: `reuse registry entry (${snap.entry.status})`,
      })
    } else
      steps.push({
        resource: "registry_entry",
        action: "create",
        id: null,
        detail: `create registry entry in ${spec.initial_status}`,
      })
  } else {
    steps.push({
      resource: "store_profile",
      action: "create",
      id: null,
      detail: "create store profile (publication off)",
    })
    steps.push({
      resource: "registry_entry",
      action: "create",
      id: null,
      detail: `create registry entry in ${spec.initial_status}`,
    })
  }

  const seen = new Set<string>()
  const unique = problems.filter((p) =>
    seen.has(p.code + p.message) ? false : (seen.add(p.code + p.message), true)
  )
  return {
    valid: unique.length === 0,
    problems: unique,
    steps,
    initial_status: spec.initial_status,
    already_provisioned: already && unique.length === 0,
  }
}
