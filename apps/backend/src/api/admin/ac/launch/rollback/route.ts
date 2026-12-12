import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { rollback } from "../../../../../lib/launch/publish/publish"
import { parse } from "../../lifecycle/shared"
import {
  id,
  launchDeps,
  requireStoreScope,
  requireUser,
  sendError,
} from "../shared"

/** store_id is required (400 store_required); another store's event is 404. */
const body = z.strictObject({ event_id: id, store_id: id.optional() })

/**
 * POST /admin/ac/launch/rollback {event_id, store_id}: restores the store's link and
 * prices from the before state of its latest applied event, as a new event
 * (signed-in admin user only). Never puts a product online again.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const input = parse(body, req.body, res)
  if (!input) return
  const store_id = requireStoreScope(input, res)
  if (!store_id) return
  try {
    res
      .status(201)
      .json(await rollback(launchDeps(req), { ...input, store_id }, actor))
  } catch (e) {
    sendError(res, e)
  }
}
