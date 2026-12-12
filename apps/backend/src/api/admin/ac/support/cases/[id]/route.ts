import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { redactForHandoff } from "../../../../../../lib/support/handoff"
import { notFound } from "../../../lifecycle/shared"
import { pathId, sendError, storeScope, support } from "../../shared"

/** Longest redacted inbound text shown to staff. */
export const INBOUND_VIEW_CHARS = 2000

/**
 * GET /admin/ac/support/cases/:id: the case with messages and history; 404
 * outside the store. Customer (inbound) text reaches staff only redacted
 * (links, addresses, numbers and tokens masked, markup and invisible
 * characters removed) as `body_redacted`, with `hidden_text_removed` set
 * when something was stripped; the raw `body` of inbound messages is not
 * returned. `order_path` is the admin path of the verified order, if any.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "support case")
  try {
    const c = await support(req).getCase(store, id)
    res.json({
      case: {
        ...c,
        order_path: c.order_id
          ? `/orders/${encodeURIComponent(c.order_id)}`
          : null,
        messages: c.messages.map((m) => {
          if (m.direction !== "inbound") return m
          const { body, ...rest } = m
          const r = redactForHandoff(body, INBOUND_VIEW_CHARS)
          return {
            ...rest,
            body_redacted: r.excerpt,
            body_truncated: r.truncated,
            hidden_text_removed: r.hidden_text_removed,
          }
        }),
      },
    })
  } catch (e) {
    sendError(res, e)
  }
}
