import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { SUPPORT_MODULE, SupportError } from "../../../../../../modules/support"
import type SupportModuleService from "../../../../../../modules/support/service"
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
 * store and first redacts the inbound message bodies of their support cases
 * (SEC-W2-05; redaction is idempotent, so a failed completion can be retried); `corrected` replaces them with `corrected_email`. Orders, payments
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
    let messages_redacted: number | undefined
    if (body.resolution === "contact_data_erased") {
      const caseIds = await privacy(req).erasureCaseIds(store, id, {
        type: "admin",
        id: user,
      })
      const support = req.scope.resolve<SupportModuleService>(SUPPORT_MODULE)
      messages_redacted = 0
      for (const case_id of caseIds) {
        try {
          const r = await support.redactInbound(store, case_id, null, {
            type: "admin",
            id: user,
          })
          messages_redacted += r.redacted
        } catch (e) {
          if (!(e instanceof SupportError && e.status === 404)) throw e
        }
      }
    }
    res.json({
      request: await privacy(req).completeRequest(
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
          ...(messages_redacted !== undefined ? { messages_redacted } : {}),
        },
        { type: "admin", id: user }
      ),
    })
  } catch (e) {
    sendError(res, e)
  }
}
