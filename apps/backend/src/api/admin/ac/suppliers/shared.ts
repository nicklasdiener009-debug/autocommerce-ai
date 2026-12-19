import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import {
  SUPPLIER_ID,
  type SupplierConfig,
} from "../../../../lib/supplier/contract"
import {
  PipelineNotWiredError,
  RegistryInputError,
  type SupplierRegistryPort,
} from "../../../../lib/supplier/orchestrator/ports"
import {
  SyncRequestError,
  containerDeps,
  type OrchestratorDeps,
} from "../../../../lib/supplier/orchestrator/run"

/**
 * Supplier admin API (supplier-pipeline.md section 13). Medusa authenticates
 * every /admin route (session or bearer; a publishable key is not admin auth).
 * Responses never carry secret values: auth config holds env-var names only,
 * plus whether each is set.
 */

export const SUPPLIERS_PATH = "/admin/ac/suppliers"
/** Upload feeds: the 5 MB feed plus JSON escaping. */
export const SYNC_BODY_LIMIT = "6mb"
export const FEED_MAX_BYTES = 5 * 1024 * 1024

export const supplierAdminRateLimit = rateLimit({
  name: "supplier_admin_ip",
  limit: () => envInt("SUPPLIER_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const deps = (req: MedusaRequest): OrchestratorDeps =>
  containerDeps(req.scope)

export const statusBody = z.strictObject({
  status: z.enum(["active", "paused", "disabled"]),
})

export const syncBody = z.strictObject({
  kind: z.enum([
    "full_import",
    "incremental",
    "stock_only",
    "price_only",
    "validation_only",
    "recovery",
  ]),
  domain: z.enum(["catalogue", "stock", "cost"]).optional(),
  content: z.string().min(1).max(FEED_MAX_BYTES).optional(),
  confirm_updates: z.boolean().optional(),
})

export const decisionBody = z.strictObject({
  decision: z.enum(["accept", "reject"]),
})

export const matchDecisionBody = z.strictObject({
  decision: z.enum(["confirmed_same", "different", "ignored"]),
})

/** Registry writes: an object; the registry's strict schema validates the rest. */
export const supplierWriteBody = z.record(z.string(), z.unknown())

export function parseBody<T>(
  schema: z.ZodType<T>,
  req: MedusaRequest,
  res: MedusaResponse
): T | undefined {
  const r = schema.safeParse(req.body ?? {})
  if (r.success) return r.data
  const issue = r.error.issues[0]
  res.status(400).json({
    code: "invalid_request",
    message: `${issue.path.join(".") || "body"}: ${issue.message}`,
  })
  return undefined
}

export const validSupplierId = (id: unknown): id is string =>
  typeof id === "string" && SUPPLIER_ID.test(id)

export const ROUTE_ID = /^[A-Za-z0-9_]{1,64}$/

export function notFound(res: MedusaResponse, what = "supplier") {
  res.status(404).json({ code: "not_found", message: `${what} not found` })
}

/** Integer query parameter within bounds, else the default. */
export function intQuery(v: unknown, def: number, min: number, max: number) {
  const n = Number(v)
  return Number.isInteger(n) && n >= min && n <= max ? n : def
}

/** Supplier as returned by the API: config with `*_ref` names and set flags only. */
export async function publicSupplier(
  registry: SupplierRegistryPort,
  s: SupplierConfig
) {
  return {
    ...s,
    secrets: await registry.secretStatus(s),
    warnings: supplierWarnings(s),
  }
}

/**
 * B174-07: an enabled supplier (not disabled) without a return address means
 * returns of its goods open an ops exception; flag it for the operator.
 */
export function supplierWarnings(
  s: Pick<SupplierConfig, "status" | "return_info">
): string[] {
  return s.status !== "disabled" && !s.return_info
    ? ["return_address_missing"]
    : []
}

/**
 * Operator decisions (price alerts, match candidates) need a signed-in admin
 * user: an API-key actor (a job or agent) gets 403 (review AG8-25 / L2).
 * Returns the user ID recorded as the deciding actor.
 */
export async function requireUser(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<string | undefined> {
  const auth = (
    req as MedusaRequest & {
      auth_context?: { actor_id?: string; actor_type?: string }
    }
  ).auth_context
  // The user must still exist: a token that outlived its user gets 403
  // (AG-015-08, as for launch, governance and support decisions).
  if (
    auth?.actor_type === "user" &&
    typeof auth.actor_id === "string" &&
    ROUTE_ID.test(auth.actor_id)
  ) {
    const [user] = await req.scope
      .resolve(Modules.USER)
      .listUsers({ id: auth.actor_id }, { take: 1 })
    if (user) return user.id
  }
  res.status(403).json({
    code: "forbidden",
    message: "this decision needs a signed-in admin user",
  })
  return undefined
}

/** Known errors to their HTTP answer; anything else to Medusa's 500 handler. */
/** HTTP status for a SyncError code: missing rows 404, bad input 400, else 409. */
export function syncErrorStatus(code: string): number {
  if (code.endsWith("_not_found")) return 404
  if (code.startsWith("invalid_")) return 400
  return 409
}

export function sendError(res: MedusaResponse, e: unknown) {
  if (e instanceof SyncRequestError) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  if (e instanceof PipelineNotWiredError) {
    res.status(503).json({
      code: "pipeline_not_wired",
      message: "the supplier pipeline is not available yet",
    })
    return
  }
  if (
    e instanceof RegistryInputError ||
    (e instanceof MedusaError && e.type === MedusaError.Types.INVALID_DATA)
  ) {
    res.status(400).json({
      code: "invalid_request",
      message: (e as Error).message.slice(0, 300),
    })
    return
  }
  if (e instanceof MedusaError && e.type === MedusaError.Types.NOT_FOUND) {
    res.status(404).json({ code: "not_found", message: "not found" })
    return
  }
  const coded = e as { name?: unknown; code?: unknown }
  const code =
    typeof coded?.code === "string" && /^[a-z_]{1,64}$/.test(coded.code)
      ? coded.code
      : null
  // The sync layer's own coded errors (D's SyncError) are answered as 4xx.
  // Only these: an HTTP status carried by any other error is not ours.
  if (coded?.name === "SyncError" && code) {
    res
      .status(syncErrorStatus(code))
      .json({ code, message: code.replace(/_/g, " ") })
    return
  }
  // A supplier's answer (e.g. its 401/403) is never surfaced as our own
  // status: it is an upstream failure (502), with our code only.
  if (coded?.name === "ConnectorError") {
    res.status(502).json({
      code: "supplier_upstream_error",
      message: code ?? "supplier request failed",
    })
    return
  }
  if (
    e instanceof MedusaError &&
    e.type === MedusaError.Types.DUPLICATE_ERROR
  ) {
    res.status(409).json({ code: "duplicate", message: "already exists" })
    return
  }
  throw e
}
