import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import {
  PUBLICATION_KINDS,
  PUBLICATION_STATUSES,
} from "../../../../../lib/launch/types"
import { parse } from "../../lifecycle/shared"
import { id, launchDeps, page, sendError } from "../shared"

const listQuery = z.strictObject({
  link_id: id.optional(),
  product_id: id.optional(),
  store_id: id.optional(),
  status: z.enum(PUBLICATION_STATUSES).optional(),
  kind: z.enum(PUBLICATION_KINDS).optional(),
  ...page,
})

/** GET /admin/ac/launch/events[?link_id&product_id&store_id&status&kind&limit&offset], newest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = parse(listQuery, req.query, res)
  if (!query) return
  const { limit, offset, ...filter } = query
  try {
    const found = await launchDeps(req).stores.listPublicationEvents(filter, {
      limit,
      offset,
    })
    res.json({ ...found, limit, offset })
  } catch (e) {
    sendError(res, e)
  }
}
