import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parse } from "../../lifecycle/shared"
import {
  knowledgeBody,
  knowledgeQuery,
  sendError,
  storeScope,
  support,
} from "../shared"

/** GET /admin/ac/support/knowledge[?key&status&language&limit&offset]: items of the store and of all stores. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const q = parse(knowledgeQuery, req.query, res)
  if (!q) return
  const { limit, offset, ...filter } = q
  try {
    res.json({
      ...(await support(req).listKnowledge(store, filter, { limit, offset })),
      limit,
      offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/support/knowledge: a new draft version of a key for the
 * store (or all stores with `all_stores: true`). It grounds nothing until an
 * admin user approves it.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const body = parse(knowledgeBody, req.body, res)
  if (!body) return
  const { all_stores, ...rest } = body
  try {
    res
      .status(201)
      .json({
        item: await support(req).createKnowledgeDraft({
          ...rest,
          store_id: all_stores ? null : store,
        }),
      })
  } catch (e) {
    sendError(res, e)
  }
}
