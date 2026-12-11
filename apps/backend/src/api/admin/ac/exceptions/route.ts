import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parse } from "../lifecycle/shared"
import { sendError } from "../finance/shared"
import { exceptions, listQuery } from "./shared"

/** GET /admin/ac/exceptions?store_id&status&kind&severity&order_id&limit&offset */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(listQuery, req.query, res)
  if (!q) return
  try {
    const { exceptions: rows, count } = await exceptions(req).list(q)
    res.json({ exceptions: rows, count, limit: q.limit, offset: q.offset })
  } catch (e) {
    sendError(res, e)
  }
}
