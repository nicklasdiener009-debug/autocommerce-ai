import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { registry } from "../../../../../../workflows/store-registry"
import { page, parse, pathId, sendError } from "../../shared"

/** GET /admin/ac/store-registry/:id/events — this store's registry history, newest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  const q = parse(z.strictObject(page), req.query, res)
  if (!q) return
  try {
    res.json({
      events: await registry(req.scope).listEvents(id, q),
      limit: q.limit,
      offset: q.offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}
