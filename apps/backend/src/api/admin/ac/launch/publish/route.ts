import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { publish } from "../../../../../lib/launch/publish/publish"
import { parse } from "../../lifecycle/shared"
import {
  id,
  launchDeps,
  requireStoreScope,
  requireUser,
  sendError,
} from "../shared"

/** store_id is required (400 store_required); another store's package is 404. */
const body = z.strictObject({
  package_id: id,
  approval_id: id,
  store_id: id.optional(),
})

/**
 * POST /admin/ac/launch/publish {package_id, approval_id, store_id}: publishes the
 * package's product in its store (signed-in admin user only; 403 for API
 * keys). 423 while another publication of the product runs.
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
      .json(await publish(launchDeps(req), { ...input, store_id }, actor))
  } catch (e) {
    sendError(res, e)
  }
}
