import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import type { AuthorizeRequest } from "../../../../../lib/ops/governance-port"
import { ROUTE_ID, governance, parse, requireUser, sendError } from "../shared"

const id = z.string().regex(ROUTE_ID)
const body = z.strictObject({
  actor: z.strictObject({ type: z.enum(["admin", "system", "agent"]), id }),
  action: z.string().max(128),
  store_id: id.nullable(),
  market: z.string().max(16).nullable(),
  supplier_id: id.nullable().optional(),
  resource: z.strictObject({ type: id, id }),
  effect_mode: z.enum(["live", "simulation"]),
  amount_minor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  currency: z
    .string()
    .regex(/^[a-z]{3}$/)
    .optional(),
  params: z.record(z.string(), z.unknown()),
  risk: z.enum(["low", "medium", "high"]).optional(),
  data_observed_at: z.iso.datetime().optional(),
  approval_id: id.optional(),
  idempotency_key: z
    .string()
    .regex(/^[\x21-\x7e]{1,256}$/)
    .default("dry-run"),
})

/**
 * POST /admin/ac/governance/evaluate: dry run of the policy for a request
 * (6.2). Writes nothing: no reservation, approval request or consumption.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!(await requireUser(req, res))) return
  const b = parse(body, req.body, res)
  if (!b) return
  try {
    res.json({
      evaluation: await governance(req).evaluateDryRun(b as AuthorizeRequest),
    })
  } catch (e) {
    sendError(res, e)
  }
}
