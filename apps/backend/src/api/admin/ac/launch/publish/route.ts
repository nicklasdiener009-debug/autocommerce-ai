import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { publish } from "../../../../../lib/launch/publish/publish"
import { parse } from "../../lifecycle/shared"
import { id, launchDeps, requireUser, sendError } from "../shared"

const body = z.strictObject({ package_id: id, approval_id: id })

/**
 * POST /admin/ac/launch/publish {package_id, approval_id}: publishes the
 * package's product in its store (signed-in admin user only; 403 for API
 * keys). 423 while another publication of the product runs.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const input = parse(body, req.body, res)
  if (!input) return
  try {
    res.status(201).json(await publish(launchDeps(req), input, actor))
  } catch (e) {
    sendError(res, e)
  }
}
