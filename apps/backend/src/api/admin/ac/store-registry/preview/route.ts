import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { previewProvisioning } from "../../../../../workflows/store-registry"
import { parse, requireUser, sendError } from "../shared"

/**
 * POST /admin/ac/store-registry/preview {spec} (admin user): what provisioning would
 * create or reuse, and the problems that would stop it. Writes nothing.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const body = parse(z.strictObject({ spec: z.unknown() }), req.body, res)
  if (!body) return
  try {
    const { spec, plan } = await previewProvisioning(req.scope, body.spec)
    res.json({ spec, plan })
  } catch (e) {
    sendError(res, e)
  }
}
