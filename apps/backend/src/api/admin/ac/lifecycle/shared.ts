import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { LIFECYCLE_MODULE } from "../../../../modules/lifecycle"
import { APPROVAL_NOTE_CODES } from "../../../../modules/lifecycle/rules"
import { LifecycleError } from "../../../../modules/lifecycle/errors"
import type LifecycleModuleService from "../../../../modules/lifecycle/service"

/**
 * Lifecycle and approval admin API (product-lifecycle.md sections 4, 5.1 and
 * 9). Medusa authenticates every /admin route; these add strict schemas, the
 * shared rate limiter and the `{code, message}` error convention.
 */

export const LIFECYCLE_PATH = "/admin/ac/lifecycle"
export const APPROVALS_PATH = "/admin/ac/approvals"

export const lifecycleAdminRateLimit = rateLimit({
  name: "lifecycle_admin_ip",
  limit: () => envInt("LIFECYCLE_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const ROUTE_ID = /^[A-Za-z0-9_-]{1,128}$/

export const lifecycle = (req: MedusaRequest) =>
  req.scope.resolve<LifecycleModuleService>(LIFECYCLE_MODULE)

export const decisionBody = z.strictObject({
  decision: z.enum(["approved", "rejected"]),
  note: z
    .string()
    .max(1000)
    .pipe(z.enum(APPROVAL_NOTE_CODES))
    .nullable()
    .optional(),
  /**
   * Optional store scope (B122-04): when given, an approval of another store,
   * or one without a store, answers 404 as if it did not exist.
   */
  store_id: z.string().regex(ROUTE_ID).optional(),
})

export const approvalsQuery = z.strictObject({
  subject_type: z
    .enum(["launch", "publication", "price", "campaign", "policy"])
    .optional(),
  subject_id: z.string().regex(ROUTE_ID).optional(),
  /** Optional store scope (AG-015-50); omitted = all stores. */
  store_id: z.string().regex(ROUTE_ID).optional(),
  decision: z.enum(["pending", "approved", "rejected", "expired"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
})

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

export function notFound(res: MedusaResponse, what: string) {
  res.status(404).json({ code: "not_found", message: `${what} not found` })
}

/** LifecycleError to its status and `{code, message}`; anything else to Medusa's 500. */
export function sendError(res: MedusaResponse, e: unknown) {
  if (e instanceof LifecycleError) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  throw e
}
