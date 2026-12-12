import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import {
  listCandidates,
  type CandidatePorts,
} from "../../../../../lib/launch/candidates"
import { LIFECYCLE_MODULE } from "../../../../../modules/lifecycle"
import { SUPPLIER_CATALOGUE_MODULE } from "../../../../../modules/supplier-catalogue"
import { parse } from "../../lifecycle/shared"
import {
  id,
  launchDeps,
  page,
  requireStoreScope,
  requireUser,
  sendError,
} from "../shared"

const query = z.strictObject({ store_id: id.optional(), ...page })

/** Overridable in unit tests; the app reads through the container. */
export const portsOf = (
  req: MedusaRequest,
  store_id: string
): CandidatePorts => {
  const catalogue = req.scope.resolve(SUPPLIER_CATALOGUE_MODULE) as any
  const lifecycle = req.scope.resolve(LIFECYCLE_MODULE) as any
  const stores = launchDeps(req).stores
  return {
    listLinks: (p) =>
      catalogue.listSupplierProductLinks(
        { product_id: { $ne: null } },
        { skip: p.skip, take: p.take, order: { id: "ASC" } }
      ),
    states: (ids) => lifecycle.currentStates(ids),
    isLive: async (link_id) => {
      const { events } = await stores.listPublicationEvents(
        { link_id, store_id, status: "applied" },
        { limit: 1 }
      )
      return events[0]?.after?.store.linked === true
    },
  }
}

/**
 * GET /admin/ac/launch/candidates?store_id&limit&offset: products that can
 * still be launched in the store (evaluated by research, not live there),
 * so the launch screen shows them before their first validation run.
 * `offset` is a position in the catalogue; continue with `next_offset`.
 * Signed-in admin user only; store_id is required (400 store_required) and
 * an unknown store is 404.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const q = parse(query, req.query, res)
  if (!q) return
  const store_id = requireStoreScope(q, res)
  if (!store_id) return
  try {
    await launchDeps(req).stores.getStore(store_id)
    const found = await listCandidates(portsOf(req, store_id), store_id, {
      limit: q.limit,
      offset: q.offset,
    })
    res.json({ ...found, limit: q.limit, offset: q.offset })
  } catch (e) {
    sendError(res, e)
  }
}
