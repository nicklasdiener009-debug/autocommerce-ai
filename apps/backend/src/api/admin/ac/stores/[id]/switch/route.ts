import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { storeSetup } from "../../../../../../modules/store-launch/setup"
import { ROUTE_ID, notFound, parse } from "../../../lifecycle/shared"
import { requireUser, sendError } from "../../../launch/shared"

const body = z
  .strictObject({
    publication_enabled: z.boolean().optional(),
    /** PROMPT-008 section 8.1 (D-033): count carts for measurement. */
    measurement_cart_counts_enabled: z.boolean().optional(),
  })
  .refine(
    (b) =>
      b.publication_enabled !== undefined ||
      b.measurement_cart_counts_enabled !== undefined,
    { message: "name at least one switch" }
  )

/**
 * POST /admin/ac/stores/:id/switch {publication_enabled?,
 * measurement_cart_counts_enabled?}: only a signed-in admin user (403 for
 * API keys). Turning publication on is an owner decision per store. Clearing
 * `restart_required` is not exposed.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const sid = req.params.id ?? ""
  if (!ROUTE_ID.test(sid)) return notFound(res, "store")
  const actor = await requireUser(req, res)
  if (!actor) return
  const input = parse(body, req.body, res)
  if (!input) return
  // The identity requireUser verified, not the raw auth_context (C-07).
  const auth = { actor_type: "user", actor_id: actor.actor_id }
  try {
    const setup = storeSetup(req.scope)
    let store: Awaited<ReturnType<typeof setup.setPublicationEnabled>> | null =
      null
    if (input.publication_enabled !== undefined)
      store = await setup.setPublicationEnabled(
        sid,
        input.publication_enabled,
        auth
      )
    if (input.measurement_cart_counts_enabled !== undefined)
      store = await setup.setMeasurementCartCountsEnabled(
        sid,
        input.measurement_cart_counts_enabled,
        auth
      )
    res.json({ store })
  } catch (e) {
    sendError(res, e)
  }
}
