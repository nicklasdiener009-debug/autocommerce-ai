import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../../../lib/log"
import { SUPPORT_MODULE } from "../../../../modules/support"
import type SupportModuleService from "../../../../modules/support/service"
import { parse } from "../lifecycle/shared"
import {
  createBody,
  hashOr503,
  listQuery,
  privacy,
  privacyActor,
  sendError,
  storeScope,
} from "./shared"

/** GET /admin/ac/privacy-requests[?status&kind&overdue&limit&offset]: earliest due first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const q = parse(listQuery, req.query, res)
  if (!q) return
  const { limit, offset, overdue, ...filter } = q
  try {
    const list = await privacy(req).listRequests(
      store,
      { ...filter, overdue: overdue === "true" },
      { limit, offset }
    )
    // The list screen never shows the free text, which may hold personal
    // data: leave `details` out of the list (IR-W2-96 L2); the single
    // request route still returns it.
    res.json({
      ...list,
      requests: list.requests.map(({ details: _details, ...row }) => row),
      limit,
      offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/privacy-requests {kind, email, language, market?, details}:
 * records a request that arrived outside the storefront. Like the contact
 * form it opens a support case (channel email) holding the customer's text.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const body = parse(createBody, req.body, res)
  if (!body) return
  const email_hash = hashOr503(res, body.email)
  if (!email_hash) return
  const actor = privacyActor(req)
  const support = req.scope.resolve<SupportModuleService>(SUPPORT_MODULE)
  let case_id: string | null = null
  try {
    const kase = await support.createCase(
      store,
      {
        market: body.market ?? null,
        language: body.language,
        channel: "email",
        body: body.details,
      },
      actor
    )
    case_id = kase.id
    const contact = await privacy(req).recordContact(store, {
      case_id: kase.id,
      email: body.email,
      email_hash,
      language: body.language,
    })
    const request = await privacy(req).createRequest(
      store,
      { kind: body.kind, contact_id: contact.id, case_id: kase.id },
      actor
    )
    res.status(201).json({ request })
  } catch (e) {
    // Three modules, no shared transaction: a case opened before the
    // failure is flagged for a person instead of lying unnoticed (L4).
    if (case_id) await flagOrphanCase(req, support, store, case_id, actor)
    sendError(res, e)
  }
}

async function flagOrphanCase(
  req: MedusaRequest,
  support: SupportModuleService,
  store: string,
  case_id: string,
  actor: ReturnType<typeof privacyActor>
) {
  try {
    await support.addInternalNote(
      store,
      case_id,
      "Privacy request intake failed after this case was opened; record the request again or close this case.",
      actor
    )
    await support.escalateCase(store, case_id, ["manual_review"], actor)
  } catch {
    req.scope.resolve(ContainerRegistrationKeys.LOGGER).warn(
      formatLog("privacy-request", "orphan_case_unflagged", {
        store_id: store,
        case_id,
      })
    )
  }
}
