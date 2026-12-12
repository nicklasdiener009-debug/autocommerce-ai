import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { rollback } from "../../../../../lib/launch/publish/publish"
import { parse } from "../../lifecycle/shared"
import { id, launchDeps, requireUser, sendError } from "../shared"

const body = z.strictObject({ event_id: id })

/**
 * POST /admin/ac/launch/rollback {event_id}: restores the store's link and
 * prices from the before state of its latest applied event, as a new event
 * (signed-in admin user only). Never puts a product online again.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const input = parse(body, req.body, res)
  if (!input) return
  try {
    res.status(201).json(await rollback(launchDeps(req), input, actor))
  } catch (e) {
    sendError(res, e)
  }
}
