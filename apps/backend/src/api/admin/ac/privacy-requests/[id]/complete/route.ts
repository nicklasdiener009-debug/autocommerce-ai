import {
  AC_PRIVACY_COMPLETED,
  emitCustomerEvent,
} from "../../../../../../modules/notifications/customer-container"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { notFound, parse } from "../../../lifecycle/shared"
import {
  completeBody,
  hashOr503,
  pathId,
  privacy,
  requireUser,
  sendError,
  storeScope,
} from "../../shared"

/**
 * POST /admin/ac/privacy-requests/:id/complete {resolution, corrected_email?}
 * (admin user only). `export_provided` needs a generated export;
 * `contact_data_erased` erases the requester's contact addresses in this
 * store; `corrected` replaces them with `corrected_email`. Orders, payments
 * and invoices are never deleted (legal retention, recorded on the request).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "privacy request")
  const body = parse(completeBody, req.body, res)
  if (!body) return
  let corrected_email_hash: string | undefined
  if (body.corrected_email) {
    corrected_email_hash = hashOr503(res, body.corrected_email)
    if (!corrected_email_hash) return
  }
  try {
    const request = await privacy(req).completeRequest(
      store,
      id,
      {
        resolution: body.resolution,
        ...(body.corrected_email
          ? {
              corrected_email: body.corrected_email,
              corrected_email_hash,
            }
          : {}),
      },
      { type: "admin", id: user }
    )
    await emitCustomerEvent(
      req.scope,
      AC_PRIVACY_COMPLETED,
      {
        store_id: store,
        request_id: id,
      },
      { template: "privacy-completed", subject: `${store}:${id}` }
    )
    res.json({ request })
  } catch (e) {
    sendError(res, e)
  }
}
