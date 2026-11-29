import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { clientIp, envInt, rateLimit } from "../../../../lib/rate-limit"
import {
  SUPPLIER_ID,
  type SupplierConfig,
} from "../../../../lib/supplier/contract"
import {
  PipelineNotWiredError,
  RegistryInputError,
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
  key: (req) => clientIp(req),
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
export function publicSupplier(
  s: SupplierConfig,
  secretStatus: Record<string, boolean>
) {
  return { ...s, secrets: secretStatus }
}

/** Known errors to their HTTP answer; anything else to Medusa's 500 handler. */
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
  if (
    e instanceof MedusaError &&
    e.type === MedusaError.Types.DUPLICATE_ERROR
  ) {
    res.status(409).json({ code: "duplicate", message: "already exists" })
    return
  }
  throw e
}
