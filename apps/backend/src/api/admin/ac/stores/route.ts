import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { storeSetup } from "../../../../modules/store-launch/setup"
import { parse } from "../lifecycle/shared"
import { launchDeps, requireUser, sendError } from "../launch/shared"

/** Field shapes are checked again, in detail, by `validateCreateInput`. */
const createBody = z.strictObject({
  name: z.string().min(1).max(120),
  market: z.enum(["nl", "de"]),
  locales: z.array(z.string().max(16)).min(1).max(4),
  storefront_url: z.string().min(1).max(2048),
  stock_location_id: z.string().max(128).nullable().optional(),
})

/**
 * POST /admin/ac/stores: creates or completes a store (sales channel, key,
 * override price list, stock link, profile). The switch starts off and a
 * restart is due (section 7.2). A signed-in admin user only (AG-015-08b):
 * an API key or a deleted user gets 403; the creation is logged with the
 * user id.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const body = parse(createBody, req.body, res)
  if (!body) return
  try {
    const { store, created } = await storeSetup(req.scope).createStore(body)
    req.scope
      .resolve(ContainerRegistrationKeys.LOGGER)
      .info(
        `[ac.store] create store=${store.id} created=${created} actor=${actor.actor_id}`
      )
    res.status(created ? 201 : 200).json({ store, created })
  } catch (e) {
    sendError(res, e)
  }
}

/** GET /admin/ac/stores: every store, oldest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  if (!parse(z.strictObject({}), req.query, res)) return
  try {
    res.json({ stores: await launchDeps(req).stores.listStores() })
  } catch (e) {
    sendError(res, e)
  }
}
