import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { StoreRegistryError } from "../../../../lib/store-registry"
import type { RegistryActor } from "../../../../modules/store-registry/service"

/**
 * Store registry admin API (commerce-operations.md 9.2, brief AG-014-01).
 * Medusa authenticates every /admin route; the shared limiter applies
 * (middlewares.ts). The store is the `:id` path segment (`store_profile.id`)
 * and every read filters by it in the query. Nothing here activates a store
 * without `store.activate`, publishes text, or calls an external service.
 */
export const STORE_REGISTRY_PATH = "/admin/ac/store-registry"

export const storeRegistryAdminRateLimit = rateLimit({
  name: "store_registry_admin_ip",
  limit: () => envInt("STORE_REGISTRY_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const ROUTE_ID = /^[A-Za-z0-9_-]{1,128}$/
export const routeId = z.string().regex(ROUTE_ID)

export const page = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
}

export function parse<T>(
  schema: z.ZodType<T>,
  value: unknown,
  res: MedusaResponse
): T | undefined {
  const r = schema.safeParse(value ?? {})
  if (r.success) return r.data
  const issue = r.error.issues[0]
  res.status(400).json({
    code: "invalid_request",
    message: `${issue.path.join(".") || "body"}: ${issue.message}`.slice(
      0,
      300
    ),
  })
  return undefined
}

/** The `:id` (or another) path parameter; a malformed one is 404 like an unknown one. */
export function pathId(
  req: MedusaRequest,
  res: MedusaResponse,
  name = "id"
): string | undefined {
  const v = req.params?.[name]
  if (typeof v === "string" && ROUTE_ID.test(v)) return v
  res.status(404).json({
    code: name === "id" ? "store_not_found" : "not_found",
    message: "not found",
  })
  return undefined
}

type Auth = { actor_id?: string; actor_type?: string }
const authOf = (req: MedusaRequest): Auth | undefined =>
  (req as MedusaRequest & { auth_context?: Auth }).auth_context

/**
 * A signed-in admin user that still exists (contract 2.1); API keys and
 * deleted users get 403 `forbidden`.
 */
export async function requireUser(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<RegistryActor | undefined> {
  const a = authOf(req)
  if (
    a?.actor_type === "user" &&
    typeof a.actor_id === "string" &&
    ROUTE_ID.test(a.actor_id)
  ) {
    const [user] = await req.scope
      .resolve(Modules.USER)
      .listUsers({ id: a.actor_id }, { take: 1 })
    if (user) return { type: "admin", id: user.id }
  }
  res
    .status(403)
    .json({ code: "forbidden", message: "this needs a signed-in admin user" })
  return undefined
}

/** Admin user → actor admin; a secret API key → actor system (contract 2.2). */
export function actorOf(req: MedusaRequest): RegistryActor {
  const a = authOf(req)
  const id =
    typeof a?.actor_id === "string" && a.actor_id
      ? a.actor_id.slice(0, 128)
      : "unknown"
  return a?.actor_type === "user"
    ? { type: "admin", id }
    : { type: "system", id: `api_key:${id}` }
}

const STATUSES = new Set([400, 403, 404, 409, 423])

/** Known errors as `{code, message[, problems]}`; anything else is rethrown (500). */
export function sendError(res: MedusaResponse, e: unknown) {
  const x = e as {
    code?: unknown
    status?: unknown
    message?: unknown
    details?: unknown
  } | null
  if (
    e instanceof StoreRegistryError ||
    (x &&
      typeof x.code === "string" &&
      /^[a-z][a-z0-9_]{1,63}$/.test(x.code) &&
      STATUSES.has(Number(x.status)))
  ) {
    const details =
      x!.details && typeof x!.details === "object"
        ? (x!.details as Record<string, unknown>)
        : {}
    res
      .status(Number(x!.status))
      .json({ code: x!.code, message: String(x!.message ?? ""), ...details })
    return
  }
  throw e
}
