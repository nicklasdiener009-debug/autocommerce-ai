import { ensureLocationShipping } from "../../lib/markets/shipping-provision"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { StoreProfile } from "../../lib/launch/types"
import type { MarketDefinition } from "../../lib/markets"
import {
  resolveGovernance,
  type GovernanceActor,
} from "../../lib/ops/governance-port"
import {
  STORE_ACTIVATE_ACTION,
  StoreRegistryError,
  assertActivatable,
  assertPlainTransition,
  medusaAmountToMinor,
  parseProvisionSpec,
  planProvisioning,
  storeNotFound,
  type ProvisionPlan,
  type ProvisionSnapshot,
  type ProvisionSpec,
  type StoreFigure,
  type StoreStatus,
} from "../../lib/store-registry"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionPort,
} from "../../lib/ops/exception-port"
import { STORE_LAUNCH_MODULE, storeSetup } from "../../modules/store-launch"
import type StoreLaunchModuleService from "../../modules/store-launch/service"
import { STORE_REGISTRY_MODULE } from "../../modules/store-registry"
import type StoreRegistryModuleService from "../../modules/store-registry/service"
import type {
  RegistryActor,
  RegistryEntry,
} from "../../modules/store-registry/service"

/**
 * App-container logic of the store registry (commerce-operations.md 9.2).
 * Module services cannot resolve other modules or governance, so Medusa
 * reads, store_launch's `StoreSetup` and `store.activate` happen here and
 * the results are passed into the registry service.
 */

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}
const query = (c: MedusaContainer) =>
  c.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
export const registry = (c: MedusaContainer) =>
  c.resolve<StoreRegistryModuleService>(STORE_REGISTRY_MODULE)
const profiles = (c: MedusaContainer) =>
  c.resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)

// store_launch naming (product-lifecycle.md 7.2); `rules.ts` there is not exported from the module index.
const apiKeyTitle = (name: string) => `Storefront: ${name}`
const priceListTitle = (name: string) => `Store prices: ${name}`

/** Read-only snapshot of Medusa and the registry for a spec. */
export async function provisionSnapshot(
  c: MedusaContainer,
  spec: ProvisionSpec
): Promise<ProvisionSnapshot> {
  const [channel] = await c
    .resolve(Modules.SALES_CHANNEL)
    .listSalesChannels({ name: spec.name }, { take: 2 })
  const profile = channel
    ? await profiles(c).findStoreByChannel(channel.id)
    : null
  const entry = profile ? await registry(c).findEntry(profile.id) : null
  const keys = (
    await c.resolve(Modules.API_KEY).listApiKeys({
      title: apiKeyTitle(spec.name),
      type: "publishable",
    } as any)
  ).filter((k: any) => !k.revoked_at)
  let key: ProvisionSnapshot["key"] = null
  if (keys[0]) {
    const { data } = await query(c).graph({
      entity: "api_key",
      fields: ["id", "revoked_at", "sales_channels.id"],
      filters: { id: keys[0].id },
    })
    key = {
      id: keys[0].id,
      revoked: Boolean((data[0] as any)?.revoked_at),
      channel_ids: ((data[0] as any)?.sales_channels ?? [])
        .map((s: any) => s?.id)
        .filter(Boolean),
    }
  }
  const [list] = await c
    .resolve(Modules.PRICING)
    .listPriceLists({ title: priceListTitle(spec.name) } as any, { take: 2 })
  const locations = await c
    .resolve(Modules.STOCK_LOCATION)
    .listStockLocations(
      spec.stock_location_id ? { id: spec.stock_location_id } : {},
      { take: 2 }
    )
  let channelLocations: string[] = []
  let channelKeyIds: string[] = []
  let channelIsDefault = false
  if (channel) {
    const { data } = await query(c).graph({
      entity: "sales_channel",
      fields: ["id", "stock_locations.id", "publishable_api_keys.id"],
      filters: { id: channel.id },
    })
    channelKeyIds = ((data[0] as any)?.publishable_api_keys ?? [])
      .map((k: any) => k?.id)
      .filter(Boolean)
    const stores = await c.resolve(Modules.STORE).listStores({}, { take: 10 })
    channelIsDefault = stores.some(
      (s: any) => s.default_sales_channel_id === channel.id
    )
    channelLocations = ((data[0] as any)?.stock_locations ?? [])
      .map((l: any) => l?.id)
      .filter(Boolean)
  }
  const regions = await c
    .resolve(Modules.REGION)
    .listRegions({}, { relations: ["countries"], take: 200 })
  return {
    channel: channel
      ? { id: channel.id, is_disabled: Boolean(channel.is_disabled) }
      : null,
    channel_key_ids: channelKeyIds,
    channel_is_default: channelIsDefault,
    profile: profile
      ? {
          id: profile.id,
          market: profile.market,
          locales: profile.locales,
          storefront_url: profile.storefront_url,
        }
      : null,
    entry: entry
      ? {
          store_id: entry.store_id,
          spec_key: entry.spec_key,
          status: entry.status,
        }
      : null,
    key,
    list: list ? { id: list.id } : null,
    stock_locations: locations.map((l: any) => ({ id: l.id })),
    channel_location_ids: channelLocations,
    regions: regions.map((r: any) => ({
      id: r.id,
      currency_code: String(r.currency_code ?? ""),
      countries: (r.countries ?? []).map((x: any) => String(x.iso_2 ?? "")),
    })),
  }
}

/** Parses the spec and plans the run. Writes nothing. */
export async function previewProvisioning(
  c: MedusaContainer,
  input: unknown
): Promise<{
  spec: ProvisionSpec
  markets: MarketDefinition[]
  plan: ProvisionPlan
}> {
  const { spec, markets } = parseProvisionSpec(input)
  const plan = planProvisioning(spec, markets, await provisionSnapshot(c, spec))
  return { spec, markets, plan }
}

/** Refuses (409 `provisioning_invalid`, with the problems) unless the plan is valid. */
export function assertPlanValid(plan: ProvisionPlan) {
  if (!plan.valid)
    throw new StoreRegistryError(
      "provisioning_invalid",
      409,
      "the provisioning preview found problems",
      {
        problems: plan.problems,
      }
    )
}

/** The Medusa side through store_launch (idempotent per store name). */
export async function ensureMedusaStore(
  c: MedusaContainer,
  spec: ProvisionSpec
): Promise<StoreProfile> {
  const { store } = await storeSetup(c).createStore({
    name: spec.name,
    market: spec.markets[0],
    locales: spec.languages,
    storefront_url: spec.storefront_url,
    stock_location_id: spec.stock_location_id,
  })
  await ensureStoreShipping(c, store.sales_channel_id, spec.markets)
  return store
}

/**
 * B169-12: shipping for the markets of a new store, on the stock location(s)
 * its channel is linked to (NL and DE at launch; a market without a rate
 * decision or without a region is skipped and logged, never guessed).
 * Idempotent: a second store sharing the location reuses the options.
 */
export async function ensureStoreShipping(
  c: MedusaContainer,
  sales_channel_id: string,
  markets: string[]
) {
  const query = c.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "sales_channel",
    fields: ["id", "stock_locations.id"],
    filters: { id: sales_channel_id },
  })
  const locations: string[] = ((data[0] as any)?.stock_locations ?? [])
    .map((l: any) => l?.id)
    .filter(Boolean)
  const regions = await c
    .resolve(Modules.REGION)
    .listRegions({}, { relations: ["countries"], take: 100 })
  const region_ids: Record<string, string> = {}
  for (const r of regions as any[])
    for (const k of r.countries ?? [])
      region_ids[String(k.iso_2).toLowerCase()] ??= r.id
  for (const location_id of locations) {
    const r = await ensureLocationShipping(c, {
      location_id,
      countries: markets,
      region_ids,
      legacy: "skip",
      set_name: `Shipping ${location_id}`,
      zone_suffix: ` ${location_id}`,
    })
    if (r.skipped.length)
      logger(c).warn(
        `[store-registry] shipping skipped sales_channel_id=${sales_channel_id} ${r.skipped
          .map((x) => `${x.country}:${x.reason}`)
          .join(",")}`
      )
  }
}

/** A registry entry with its store_profile; 404 when either is missing. */
export async function storeView(
  c: MedusaContainer,
  store_id: string
): Promise<{ entry: RegistryEntry; profile: StoreProfile }> {
  const entry = await registry(c).getEntry(store_id)
  const profile = await profiles(c)
    .getStore(store_id)
    .catch(() => null)
  if (!profile) throw storeNotFound()
  return { entry, profile }
}

const PLAIN_CLOSING: readonly StoreStatus[] = ["paused", "archived"]

const logger = (c: MedusaContainer) =>
  c.resolve(ContainerRegistrationKeys.LOGGER) as { warn(m: string): void }

/**
 * Enables or disables the store's Medusa sales channel through the sales
 * channel module (resolved from the container, so a test can make it fail).
 * Idempotent. A disabled channel refuses new carts; AG-014-02 refuses
 * checkout start for paused and archived stores.
 */
async function setChannelDisabled(
  c: MedusaContainer,
  sales_channel_id: string,
  is_disabled: boolean
) {
  await c
    .resolve(Modules.SALES_CHANNEL)
    .updateSalesChannels(sales_channel_id, { is_disabled })
}

async function channelDisabled(c: MedusaContainer, sales_channel_id: string) {
  const [ch] = await c
    .resolve(Modules.SALES_CHANNEL)
    .listSalesChannels({ id: sales_channel_id }, { take: 1 })
  return Boolean(ch?.is_disabled)
}

/**
 * Opens one ops exception (deduped per store and reason) when the registry
 * status and the sales channel disagree after a partial failure. A failing
 * exception port is logged, never thrown, so the caller's error stands.
 */
async function openChannelMismatch(
  c: MedusaContainer,
  entry: RegistryEntry,
  reason_code: string,
  evidence: Record<string, unknown>
): Promise<string | null> {
  logger(c).warn(
    `[store-registry] sales channel state mismatch store_id=${entry.store_id} reason=${reason_code}`
  )
  try {
    const port = c.resolve<ExceptionPort>(EXCEPTION_PORT_KEY)
    const r = await port.open({
      kind: "reconciliation_discrepancy",
      severity: "high",
      store_id: entry.sales_channel_id,
      subject_type: "store",
      subject_id: entry.store_id,
      dedupe_key: `store-channel:${entry.store_id}:${reason_code}`,
      reason_code,
      evidence: { store_id: entry.store_id, ...evidence },
      responsible_role: "operations",
      recommended_action: "align_sales_channel_with_store_status",
      retry_eligible: true,
      approval_required: false,
    })
    return r.id
  } catch {
    logger(c).warn(
      `[store-registry] could not open the channel mismatch exception store_id=${entry.store_id}`
    )
    return null
  }
}

const partialFailure = (
  message: string,
  exception_id: string | null,
  status: string
) =>
  new StoreRegistryError("store_partial_failure", 409, message, {
    exception_id,
    registry_status: status,
  })

/** Whether this store's own pause or archive disabled the channel (last status change came from paused). */
async function disabledByRegistry(c: MedusaContainer, entry: RegistryEntry) {
  const events = (await registry(c).listEvents(entry.store_id, {
    limit: 100,
  })) as { kind: string; from_status: string | null }[]
  const last = events.find((e) => e.kind === "status_changed")
  return last?.from_status === "paused"
}

/**
 * Plain status change (SEC-0915-46, IR-W2-29).
 * - paused / archived fail closed: the channel is disabled first, then the
 *   status is written. If the status write fails, the channel's previous
 *   state is restored; if that restore fails too, an exception is opened and
 *   409 `store_partial_failure` says so. A repeat re-runs the disable.
 * - paused → staging writes the status, then re-enables the channel (a store
 *   left in staging with a closed channel is safe); a failed enable opens an
 *   exception and returns 409 `store_partial_failure`. A staging repeat
 *   re-enables only a channel this store's own pause disabled.
 */
export async function changeStoreStatus(
  c: MedusaContainer,
  store_id: string,
  to: StoreStatus,
  actor: RegistryActor,
  expected_version?: number
): Promise<RegistryEntry> {
  const { entry: before, profile } = await storeView(c, store_id)
  const channel = profile.sales_channel_id
  const repeat =
    before.status === to && (PLAIN_CLOSING.includes(to) || to === "staging")

  if (PLAIN_CLOSING.includes(to)) {
    if (!repeat) {
      assertPlainTransition(before.status, to)
      if (expected_version !== undefined && before.version !== expected_version)
        throw new StoreRegistryError(
          "version_conflict",
          409,
          "the store changed since it was read"
        )
    }
    const wasDisabled = await channelDisabled(c, channel)
    await setChannelDisabled(c, channel, true)
    if (repeat) return before
    try {
      return await registry(c).changeStatus(
        store_id,
        to,
        actor,
        expected_version
      )
    } catch (e) {
      if (wasDisabled) throw e
      try {
        await setChannelDisabled(c, channel, false)
      } catch {
        const id = await openChannelMismatch(
          c,
          before,
          "channel_closed_status_unchanged",
          { status: before.status, wanted: to }
        )
        throw partialFailure(
          `the status was not changed and the sales channel could not be reopened; an exception was opened`,
          id,
          before.status
        )
      }
      throw e
    }
  }

  const reopen =
    to === "staging" &&
    (repeat ? await disabledByRegistry(c, before) : before.status === "paused")
  const entry = repeat
    ? before
    : await registry(c).changeStatus(store_id, to, actor, expected_version)
  if (reopen) {
    try {
      await setChannelDisabled(c, channel, false)
    } catch {
      const id = await openChannelMismatch(c, entry, "channel_not_reopened", {
        status: entry.status,
      })
      throw partialFailure(
        `the store is ${entry.status} but its sales channel could not be reopened; an exception was opened`,
        id,
        entry.status
      )
    }
  }
  return entry
}

export type ActivationResult =
  | { outcome: "activated"; entry: RegistryEntry; changed: boolean }
  | {
      outcome: "require_approval"
      reasons: string[]
      approval_request_id: string
      policy_version: string
    }
  | { outcome: "deny"; reasons: string[]; policy_version: string }

/**
 * `store.activate` (contract 6.1, catalogue level 0): checks locally first
 * (status, store_launch setup rules), then asks governance in the app
 * container immediately before the change, acts only on `allow`, and
 * confirms the outcome. Nothing is written on `deny` or `require_approval`.
 */
export async function activateStore(
  c: MedusaContainer,
  input: {
    store_id: string
    actor: RegistryActor
    idempotency_key: string
    approval_id?: string
  }
): Promise<ActivationResult> {
  const { entry, profile } = await storeView(c, input.store_id)
  const authorizeKey = `store.activate:${input.store_id}:${input.idempotency_key}`
  // A repeat of a finished activation returns it without asking governance
  // again, but only while the store is still active; a key whose attempt
  // failed (reservation released) or that belongs to another store is never reused.
  const attempt = await registry(c).activationAttempt(
    input.store_id,
    authorizeKey
  )
  if (attempt === "succeeded" && entry.status === "active")
    return { outcome: "activated", entry, changed: false }
  if (attempt !== null)
    throw new StoreRegistryError(
      "idempotency_key_reused",
      409,
      "this idempotency key was already used; send a new one"
    )
  assertActivatable(entry.status)
  // Pausing disabled the sales channel; recovery re-enables it below.
  const problems = (await storeSetup(c).inspectStore(input.store_id)).filter(
    (p) => !(entry.status === "paused" && p === "sales_channel_disabled")
  )
  if (problems.length)
    throw new StoreRegistryError(
      "store_misconfigured",
      409,
      "the store breaks its setup rules",
      { problems }
    )
  const governance = resolveGovernance(c)
  const actor: GovernanceActor = { type: input.actor.type, id: input.actor.id }
  const auth = await governance.authorize({
    actor,
    action: STORE_ACTIVATE_ACTION,
    store_id: input.store_id,
    market: entry.markets[0] ?? null,
    resource: { type: "store", id: input.store_id },
    // Activating a store changes what customers can reach: never a simulation.
    effect_mode: "live",
    params: {
      store_id: input.store_id,
      spec_key: entry.spec_key,
      from_status: entry.status,
    },
    risk: "high",
    // Freshness of what the action relies on: the registry entry as read above.
    data_observed_at: entry.updated_at,
    ...(input.approval_id ? { approval_id: input.approval_id } : {}),
    idempotency_key: authorizeKey,
  })
  if (auth.decision === "deny")
    return {
      outcome: "deny",
      reasons: auth.reasons,
      policy_version: auth.policy_version,
    }
  if (auth.decision === "require_approval")
    return {
      outcome: "require_approval",
      reasons: auth.reasons,
      approval_request_id: auth.approval_request_id,
      policy_version: auth.policy_version,
    }
  let r: { entry: RegistryEntry; changed: boolean }
  let reenabled = false
  try {
    if (entry.status === "paused") {
      await setChannelDisabled(c, profile.sales_channel_id, false)
      reenabled = true
    }
    r = await registry(c).activate(input.store_id, {
      actor: input.actor,
      authorization: auth,
      idempotency_key: authorizeKey,
    })
  } catch (e) {
    // The change did not happen: keep a paused store closed, burn the key,
    // then release the reservation.
    if (reenabled)
      await setChannelDisabled(c, profile.sales_channel_id, true).catch(
        async () => {
          await openChannelMismatch(c, entry, "channel_open_store_paused", {
            status: entry.status,
          })
        }
      )
    await registry(c)
      .recordActivationFailure(input.store_id, authorizeKey, input.actor)
      .catch(() => undefined)
    await governance
      .confirm({ idempotency_key: authorizeKey }, { status: "failed" })
      .catch(() => undefined)
    throw e
  }
  // The store is active now. A failing confirm must not report the change as
  // failed; it is logged and the reservation stays as governance left it.
  try {
    await governance.confirm(
      { idempotency_key: authorizeKey },
      { status: "succeeded" }
    )
  } catch {
    logger(c).warn(
      `[store-registry] store.activate confirm failed store_id=${input.store_id}`
    )
  }
  return { outcome: "activated", entry: r.entry, changed: r.changed }
}

// ----- store-scoped Medusa reads ------------------------------------------------

/** Order fields a store view shows: no customer, address or e-mail fields. */
const ORDER_FIELDS = [
  "id",
  "display_id",
  "status",
  "currency_code",
  "sales_channel_id",
  "created_at",
  "total",
]

const toOrder = (o: any) => ({
  id: o.id,
  display_id: o.display_id ?? null,
  status: o.status,
  currency_code: String(o.currency_code ?? "").toLowerCase(),
  sales_channel_id: o.sales_channel_id,
  created_at: new Date(o.created_at).toISOString(),
  total: o.total == null ? null : String(o.total),
})

/** Orders of one store (its sales channel), newest first; the filter is in the query. */
export async function listStoreOrders(
  c: MedusaContainer,
  profile: StoreProfile,
  p: { limit: number; offset: number }
) {
  const { data, metadata } = (await query(c).graph({
    entity: "order",
    fields: ORDER_FIELDS,
    filters: { sales_channel_id: profile.sales_channel_id },
    pagination: {
      take: p.limit,
      skip: p.offset,
      order: { created_at: "DESC" },
    },
  })) as { data: any[]; metadata?: { count?: number } }
  return { orders: data.map(toOrder), count: metadata?.count ?? data.length }
}

/** One order of a store; another store's order is 404 `order_not_found`. */
export async function getStoreOrder(
  c: MedusaContainer,
  profile: StoreProfile,
  order_id: string
) {
  const { data } = await query(c).graph({
    entity: "order",
    fields: ORDER_FIELDS,
    filters: { id: order_id, sales_channel_id: profile.sales_channel_id },
  })
  const o = data.find(
    (x: any) =>
      x.id === order_id && x.sales_channel_id === profile.sales_channel_id
  )
  if (!o)
    throw new StoreRegistryError("order_not_found", 404, "order not found")
  return toOrder(o)
}

/** Orders read per store for the report; more than this marks the figure incomplete. */
export const REPORT_MAX_ORDERS = 1000

/** Revenue and order count of one store from Medusa orders (canceled orders left out). */
export async function storeFigure(
  c: MedusaContainer,
  entry: RegistryEntry,
  profile: StoreProfile
): Promise<StoreFigure> {
  const { data } = await query(c).graph({
    entity: "order",
    fields: ["id", "status", "currency_code", "total", "sales_channel_id"],
    filters: { sales_channel_id: profile.sales_channel_id },
    pagination: {
      take: REPORT_MAX_ORDERS + 1,
      skip: 0,
      order: { created_at: "DESC" },
    },
  })
  const rows = data.filter(
    (o: any) =>
      o.sales_channel_id === profile.sales_channel_id && o.status !== "canceled"
  )
  const incomplete = data.length > REPORT_MAX_ORDERS
  const counted = rows.slice(0, REPORT_MAX_ORDERS)
  let revenue = 0
  let unknownTotal = false
  for (const o of counted) {
    if (String(o.currency_code ?? "").toLowerCase() !== profile.currency) {
      unknownTotal = true
      continue
    }
    const cents = medusaAmountToMinor(o.total, profile.currency)
    if (cents === null) {
      unknownTotal = true
      continue
    }
    revenue += cents
    if (!Number.isSafeInteger(revenue))
      throw new StoreRegistryError(
        "total_overflow",
        409,
        "store revenue is out of range"
      )
  }
  return {
    store_id: entry.store_id,
    currency: profile.currency,
    revenue_minor: revenue,
    order_count: counted.length,
    label: incomplete || unknownTotal ? "incomplete" : "actual",
  }
}
