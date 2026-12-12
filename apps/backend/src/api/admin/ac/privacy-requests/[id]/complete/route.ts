import {
  AC_PRIVACY_COMPLETED,
  emitCustomerEvent,
} from "../../../../../../modules/notifications/customer-container"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { SUPPORT_MODULE } from "../../../../../../modules/support"
import type SupportModuleService from "../../../../../../modules/support/service"
import { PrivacyRequestError } from "../../../../../../modules/privacy-request/rules"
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
 * store and first redacts their support data (`eraseRequester`, SEC-W2-05;
 * idempotent, so a failed completion can be retried); `corrected` replaces
 * them with `corrected_email`. Orders, payments and invoices are never
 * deleted (legal retention, recorded on the request).
 */

/** Redaction rounds before a still-changing request answers 409. */
const MAX_ERASURE_ATTEMPTS = 3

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
  const complete = (erasure?: {
    case_ids: string[]
    messages_redacted: number
  }) =>
    privacy(req).completeRequest(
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
        ...(erasure ? { erasure } : {}),
      },
      { type: "admin", id: user }
    )
  // Customer notice after completion (AG-013-12).
  const emitCompleted = () =>
    emitCustomerEvent(
      req.scope,
      AC_PRIVACY_COMPLETED,
      { store_id: store, request_id: id },
      { template: "privacy-completed", subject: `${store}:${id}` }
    )
  try {
    const admin = { type: "admin" as const, id: user }
    if (body.resolution === "contact_data_erased") {
      const support = req.scope.resolve<SupportModuleService>(SUPPORT_MODULE)
      // Redact, then complete; completion re-checks the targets under its
      // lock and answers 409 erasure_targets_changed if a contact arrived in
      // between (IR-W2-50 F2), so redact again with the new targets.
      for (let attempt = 1; ; attempt++) {
        const targets = await privacy(req).erasureTargets(store, id, admin)
        const r = await support.eraseRequester(store, targets, admin)
        try {
          const request = await complete({
            case_ids: targets.case_ids,
            messages_redacted: r.redacted,
          })
          // Second pass: messages that reached these cases between the
          // redaction and the completion (idempotent).
          await support.eraseRequester(store, targets, admin)
          await emitCompleted()
          res.json({ request })
          return
        } catch (e) {
          if (
            attempt < MAX_ERASURE_ATTEMPTS &&
            e instanceof PrivacyRequestError &&
            e.code === "erasure_targets_changed"
          )
            continue
          throw e
        }
      }
    }
    const request = await complete()
    await emitCompleted()
    res.json({ request })
  } catch (e) {
    sendError(res, e)
  }
}
