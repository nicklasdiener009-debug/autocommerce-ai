import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  runWithRequestId,
  sanitizeRequestId,
} from "../lib/log/request-context"

/**
 * Global middleware (AG-015-21): settles one request id per request, sets
 * `req.requestId` (which Medusa's access log prints), echoes it in the
 * `x-request-id` response header and runs the rest of the chain inside the
 * logging context so `formatLog` lines carry it.
 */
export function requestIdMiddleware(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const id = sanitizeRequestId(req.headers["x-request-id"])
  ;(req as MedusaRequest & { requestId?: string }).requestId = id
  res.setHeader("x-request-id", id)
  runWithRequestId(id, () => next())
}
