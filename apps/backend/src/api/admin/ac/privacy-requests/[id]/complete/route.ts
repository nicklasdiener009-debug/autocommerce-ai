import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { emailHash } from "../../../../../../lib/support-intake/email"
import { notFound, parse } from "../../../lifecycle/shared"
import {
  completeBody,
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
  try {
    res.json({
      request: await privacy(req).completeRequest(
        store,
        id,
        {
          resolution: body.resolution,
          ...(body.corrected_email
            ? {
                corrected_email: body.corrected_email,
                corrected_email_hash: emailHash(body.corrected_email),
              }
            : {}),
        },
        { type: "admin", id: user }
      ),
    })
  } catch (e) {
    sendError(res, e)
  }
}
