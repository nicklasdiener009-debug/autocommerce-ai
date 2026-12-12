import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { SUPPORT_MODULE, SupportError } from "../../../../../../modules/support"
import type SupportModuleService from "../../../../../../modules/support/service"
import { notFound, parse } from "../../../lifecycle/shared"
import {
  ORDER_PERSONAL_FIELDS,
  emptyBody,
  pathId,
  privacy,
  requireUser,
  sendError,
  storeScope,
} from "../../shared"

/**
 * POST /admin/ac/privacy-requests/:id/export (admin user only): a listing of
 * the personal data stored about the requester in this store, generated on
 * request for an in-progress (verified) request. It is returned to the admin
 * only: never stored, never e-mailed. Contents: the contact addresses this
 * module holds, the customer's own messages in the linked support cases,
 * and, for a verified order, the order id with the Medusa fields that hold
 * personal data (values stay in Medusa under legal retention).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "privacy request")
  if (!parse(emptyBody, req.body, res)) return
  try {
    const { request, contacts } = await privacy(req).exportContacts(store, id, {
      type: "admin",
      id: user,
    })
    const support = req.scope.resolve<SupportModuleService>(SUPPORT_MODULE)
    const caseIds = [...new Set(contacts.map((c) => c.case_id))]
    const cases: Record<string, unknown>[] = []
    for (const case_id of caseIds) {
      try {
        const c = await support.getCase(store, case_id)
        cases.push({
          id: c.id,
          created_at: c.created_at,
          channel: c.channel,
          language: c.language,
          status: c.status,
          inbound_messages: c.messages
            .filter((m) => m.direction === "inbound")
            .map((m) => ({ created_at: m.created_at, body: m.body })),
        })
      } catch (e) {
        if (!(e instanceof SupportError && e.status === 404)) throw e
      }
    }
    res.json({
      export: {
        request_id: request.id,
        generated_at: request.export_generated_at,
        store_id: store,
        contacts,
        support_cases: cases,
        order: request.order_id
          ? {
              order_id: request.order_id,
              fields_held_in_medusa: ORDER_PERSONAL_FIELDS,
              note: "Order data is kept for the legal retention period; read the values in Medusa admin.",
            }
          : null,
      },
    })
  } catch (e) {
    sendError(res, e)
  }
}
