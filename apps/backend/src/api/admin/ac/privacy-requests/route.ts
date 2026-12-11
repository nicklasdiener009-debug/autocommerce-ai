import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { emailHash } from "../../../../lib/support-intake/email"
import { SUPPORT_MODULE } from "../../../../modules/support"
import type SupportModuleService from "../../../../modules/support/service"
import { parse } from "../lifecycle/shared"
import {
  createBody,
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
    res.json({
      ...(await privacy(req).listRequests(
        store,
        { ...filter, overdue: overdue === "true" },
        { limit, offset }
      )),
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
  const actor = privacyActor(req)
  try {
    const kase = await req.scope
      .resolve<SupportModuleService>(SUPPORT_MODULE)
      .createCase(
        store,
        {
          market: body.market ?? null,
          language: body.language,
          channel: "email",
          body: body.details,
        },
        actor
      )
    const contact = await privacy(req).recordContact(store, {
      case_id: kase.id,
      email: body.email,
      email_hash: emailHash(body.email),
      language: body.language,
    })
    const request = await privacy(req).createRequest(
      store,
      { kind: body.kind, contact_id: contact.id, case_id: kase.id },
      actor
    )
    res.status(201).json({ request })
  } catch (e) {
    sendError(res, e)
  }
}
