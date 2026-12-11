import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { unpublish } from "../../../../../lib/launch/publish/publish"
import { parse } from "../../lifecycle/shared"
import { id, launchDeps, requireUser, sendError } from "../shared"

const body = z.strictObject({ link_id: id, store_id: id })

/**
 * POST /admin/ac/launch/unpublish {link_id, store_id}: removes the product
 * from one store at once (signed-in admin user only, no approval; D-032
 * item 4). The last store's unpublish sets `draft` and moves 7 → 6.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const input = parse(body, req.body, res)
  if (!input) return
  const actor = await requireUser(req, res)
  if (!actor) return
  try {
    res.status(201).json(await unpublish(launchDeps(req), input, actor))
  } catch (e) {
    sendError(res, e)
  }
}
