import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { unpublish } from "../../../../../lib/launch/publish/publish"
import { parse } from "../../lifecycle/shared"
import {
  id,
  launchDeps,
  requireStoreScope,
  requireUser,
  sendError,
} from "../shared"

/** store_id is required (400 store_required, as on every launch action). */
const body = z.strictObject({ link_id: id, store_id: id.optional() })

/**
 * POST /admin/ac/launch/unpublish {link_id, store_id}: removes the product
 * from one store at once (signed-in admin user only, no approval; D-032
 * item 4). The last store's unpublish sets `draft` and moves 7 → 6.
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
      .json(
        await unpublish(
          launchDeps(req),
          { link_id: input.link_id, store_id },
          actor
        )
      )
  } catch (e) {
    sendError(res, e)
  }
}
