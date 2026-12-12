import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { buildPackage } from "../../../../../lib/launch/publish/package"
import { parse } from "../../lifecycle/shared"
import { actorOf } from "../../research/shared"
import { id, launchDeps, page, sendError } from "../shared"
import { refuseDeletedUser } from "../../live-actor"

const buildBody = z.strictObject({ link_id: id, store_id: id })
const listQuery = z.strictObject({
  link_id: id.optional(),
  product_id: id.optional(),
  store_id: id.optional(),
  ...page,
})

/**
 * POST /admin/ac/launch/packages {link_id, store_id}: builds and stores a
 * launch package (append-only). 409 `not_ready` with the readiness results
 * unless every check is ready and the link is eligible for the store.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!(await refuseDeletedUser(req, res))) return
  const body = parse(buildBody, req.body, res)
  if (!body) return
  try {
    const pkg = await buildPackage(launchDeps(req), body, actorOf(req))
    res.status(201).json({ package: pkg })
  } catch (e) {
    sendError(res, e)
  }
}

/** GET /admin/ac/launch/packages[?link_id&product_id&store_id&limit&offset], newest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = parse(listQuery, req.query, res)
  if (!query) return
  const { limit, offset, ...filter } = query
  try {
    const found = await launchDeps(req).stores.listLaunchPackages(filter, {
      limit,
      offset,
    })
    res.json({ ...found, limit, offset })
  } catch (e) {
    sendError(res, e)
  }
}
