import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { STORE_LAUNCH_MODULE } from "../../modules/store-launch/setup"

/**
 * Store channels are managed (AG-007-12, security review S-01/S-04,
 * product-lifecycle.md 7.2, D-032). A product enters, leaves or changes
 * status in a store's sales channel only through the governed store_launch
 * publication flow, which runs in-process and never through these routes.
 * Medusa's own admin routes would otherwise put an unapproved product into a
 * store at the general price. Users and secret API keys are refused alike
 * (403 `store_channels_managed`); products outside every store channel keep
 * the normal admin behaviour.
 *
 * Wiring: `src/api/middlewares.ts`. Each guard fails closed: a lookup error
 * reaches Medusa's error handler and the write does not run.
 */

export const STORE_CHANNELS_MANAGED = {
  code: "store_channels_managed",
  message:
    "Store sales channels are managed by store publication; use the launch routes",
} as const

/** Body keys of a product write that would change what a store sells. */
const STORE_SENSITIVE_PRODUCT_KEYS = ["sales_channels", "status", "variants"]

export type StoreScope = { channels: Set<string>; keys: Set<string> }

/** The channels and publishable keys of every store (empty without the module). */
export async function storeScope(
  scope: MedusaRequest["scope"]
): Promise<StoreScope> {
  const out: StoreScope = { channels: new Set(), keys: new Set() }
  if (!scope.hasRegistration(STORE_LAUNCH_MODULE)) return out
  const stores = await (scope.resolve(STORE_LAUNCH_MODULE) as any).listStores()
  for (const s of stores as {
    sales_channel_id: string
    publishable_key_id: string
  }[]) {
    out.channels.add(s.sales_channel_id)
    out.keys.add(s.publishable_key_id)
  }
  return out
}

/** The ids of `product_ids` that are linked to a store channel now. */
export async function storeLinkedProducts(
  scope: MedusaRequest["scope"],
  product_ids: string[],
  stores: StoreScope
): Promise<Set<string>> {
  const ids = [
    ...new Set(product_ids.filter((id) => typeof id === "string" && id)),
  ]
  if (!ids.length || !stores.channels.size) return new Set()
  const query = scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: ["id", "sales_channels.id"],
    filters: { id: ids },
  })
  return new Set(
    (data as any[])
      .filter((p) =>
        (p.sales_channels ?? []).some((c: any) => stores.channels.has(c?.id))
      )
      .map((p) => p.id as string)
  )
}

const channelIds = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.map((c) => (typeof c === "string" ? c : (c as any)?.id)).filter(Boolean)
    : []

const names = (v: unknown, stores: StoreScope) =>
  channelIds(v).some((id) => stores.channels.has(id))

const has = (body: unknown, key: string) =>
  !!body && typeof body === "object" && key in (body as object)

function refuse(res: MedusaResponse) {
  res.status(403).json(STORE_CHANNELS_MANAGED)
}

/**
 * Wraps a guard so that an error goes to Medusa's error handler (fail closed)
 * and `next` runs only when the guard allows the request.
 */
const guard =
  (allowed: (req: MedusaRequest, stores: StoreScope) => Promise<boolean>) =>
  async (req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) => {
    try {
      const stores = await storeScope(req.scope)
      if (await allowed(req, stores)) return next()
      refuse(res)
    } catch (e) {
      next(e)
    }
  }

/** A product body may not name a store channel. */
const createAllowed = (body: any, stores: StoreScope) =>
  !names(body?.sales_channels, stores)

/**
 * An update of a store-linked product may not touch its channels, status or
 * variants; any update may not name a store channel.
 */
const updateAllowed = (body: any, linked: boolean, stores: StoreScope) =>
  !names(body?.sales_channels, stores) &&
  !(linked && STORE_SENSITIVE_PRODUCT_KEYS.some((k) => has(body, k)))

/** POST /admin/products. */
export const guardProductCreate = guard(async (req, stores) =>
  createAllowed(req.body, stores)
)

/** POST and DELETE /admin/products/:id. */
export const guardProductUpdate = guard(async (req, stores) => {
  const id = req.params.id
  const linked = (await storeLinkedProducts(req.scope, [id], stores)).has(id)
  if (req.method === "DELETE") return !linked
  return updateAllowed(req.body, linked, stores)
})

/** POST /admin/products/batch {create, update, delete}. */
export const guardProductBatch = guard(async (req, stores) => {
  const body = (req.body ?? {}) as any
  const creates: any[] = Array.isArray(body.create) ? body.create : []
  const updates: any[] = Array.isArray(body.update) ? body.update : []
  const deletes: string[] = Array.isArray(body.delete) ? body.delete : []
  if (!creates.every((c) => createAllowed(c, stores))) return false
  const linked = await storeLinkedProducts(
    req.scope,
    [...updates.map((u) => u?.id), ...deletes],
    stores
  )
  return (
    updates.every((u) => updateAllowed(u, linked.has(u?.id), stores)) &&
    !deletes.some((id) => linked.has(id))
  )
})

/**
 * True for .../variants/batch as Express routes it (B122-10): the router is
 * case-insensitive and ignores one trailing slash, so a case-sensitive
 * endsWith("/batch") would treat /BATCH or /batch/ as a single create.
 */
export function isBatchPath(path: string | undefined): boolean {
  return /\/batch\/?$/i.test(String(path ?? "").split("?")[0])
}

/**
 * POST /admin/products/:id/variants and /variants/batch: a new variant of a
 * store-linked product has no store price, so it would sell at the general
 * price. Updates and deletes of existing variants stay open (base prices do
 * not reach a store; store prices come from its own list).
 */
export const guardVariantCreate = guard(async (req, stores) => {
  const id = req.params.id
  if (!(await storeLinkedProducts(req.scope, [id], stores)).has(id)) return true
  const body = (req.body ?? {}) as any
  if (isBatchPath(req.path))
    return !(Array.isArray(body.create) && body.create.length)
  return false
})

/** POST /admin/sales-channels/:id/products {add, remove} on a store channel. */
export const guardChannelProducts = guard(
  async (req, stores) => !stores.channels.has(req.params.id)
)

/**
 * POST /admin/api-keys/:id/sales-channels: a store's key keeps exactly its
 * channel (S-04), and no key gets a store channel added.
 */
export const guardKeyChannels = guard(async (req, stores) => {
  const body = (req.body ?? {}) as any
  return !stores.keys.has(req.params.id) && !names(body.add, stores)
})

/**
 * Medusa's CSV product import can set channels and status for any product;
 * catalogue changes go through /admin/ac/catalogue-import instead.
 */
export function rejectMedusaProductImport(
  _req: MedusaRequest,
  res: MedusaResponse,
  _next: MedusaNextFunction
) {
  refuse(res)
}

/**
 * POST /admin/workflows-executions/:workflow_id/run and its steps/success
 * and steps/failure routes run or complete any registered workflow with any
 * input, for example linking products to a store channel or forcing a step
 * of a publication. Nothing in AutoCommerce uses them; reading executions
 * (GET) stays open.
 */
export function rejectManualWorkflowRuns(
  _req: MedusaRequest,
  res: MedusaResponse,
  _next: MedusaNextFunction
) {
  refuse(res)
}

/**
 * POST and DELETE /admin/price-preferences: switching tax-inclusive pricing
 * for EUR or a region changes every store's effective price by the VAT
 * amount, outside any price approval (lead review of the fix round).
 */
export function rejectPricePreferenceWrites(
  _req: MedusaRequest,
  res: MedusaResponse,
  _next: MedusaNextFunction
) {
  res.status(403).json({
    code: "price_preferences_managed",
    message:
      "Tax-inclusive price preferences change every store price; they are fixed by configuration",
  })
}
