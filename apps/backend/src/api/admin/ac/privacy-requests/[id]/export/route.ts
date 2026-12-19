import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { SUPPORT_MODULE, SupportError } from "../../../../../../modules/support"
import type SupportModuleService from "../../../../../../modules/support/service"
import { MARKETING_OPS_MODULE } from "../../../../../../modules/marketing-ops"
import type MarketingOpsModuleService from "../../../../../../modules/marketing-ops/service"
import {
  consentHashKey,
  subjectKey,
} from "../../../../../../lib/marketing-ops/consent"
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
 * the requester's privacy requests, marketing consent records, and, for a verified order, the order id with the Medusa fields that hold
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
          // Replies actually sent to the requester (B124-03): they can repeat
          // personal data. Drafts and internal notes stay out.
          outbound_messages: c.messages
            .filter((m) => m.direction === "outbound_approved")
            .map((m) => ({ created_at: m.created_at, body: m.body })),
        })
      } catch (e) {
        if (!(e instanceof SupportError && e.status === 404)) throw e
      }
    }
    // Consent records hold only the store-scoped subject key, so the key is
    // derived from each exported address. Without a configured hash key the
    // export says so instead of silently omitting them.
    const hashKey = consentHashKey()
    const keys = hashKey
      ? contacts
          .filter((c) => c.email)
          .map((c) => subjectKey(store, c.email as string, hashKey))
      : []
    const marketing =
      req.scope.resolve<MarketingOpsModuleService>(MARKETING_OPS_MODULE)
    const consent_records = await marketing.consentHistory(store, keys)
    const privacy_requests = await privacy(req).exportRequests(
      store,
      contacts.map((c) => c.id)
    )
    res.json({
      export: {
        request_id: request.id,
        generated_at: request.export_generated_at,
        store_id: store,
        contacts,
        support_cases: cases,
        privacy_requests,
        consent_records,
        consent_records_note: hashKey
          ? null
          : "Consent records could not be matched: no consent hash key is configured.",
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
