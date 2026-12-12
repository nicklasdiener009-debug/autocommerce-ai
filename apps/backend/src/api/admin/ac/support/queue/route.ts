import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { redactForHandoff } from "../../../../../lib/support/handoff"
import { parse } from "../../lifecycle/shared"
import { queueQuery, sendError, storeScope, support } from "../shared"

/**
 * GET /admin/ac/support/queue[?reason&limit&offset]: the hand-off queue
 * (AG-010-12). The store's escalated cases, most urgent first and oldest
 * first within a priority, each with its reasons and a redacted excerpt of
 * the customer's text (never the full body). 400 without the store header.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const q = parse(queueQuery, req.query, res)
  if (!q) return
  const { limit, offset, ...filter } = q
  try {
    const r = await support(req).escalatedQueue(store, filter, {
      limit,
      offset,
    })
    const now = Date.now()
    res.json({
      count: r.count,
      awaiting_classification: r.awaiting_classification,
      limit,
      offset,
      queue: r.cases.map(({ inbound_text, ...c }) => ({
        id: c.id,
        store_id: c.store_id,
        status: c.status,
        priority: c.priority,
        category: c.category,
        language: c.language,
        channel: c.channel,
        market: c.market,
        reasons: c.escalation_reasons,
        signals: c.signals,
        identity_state: c.identity_state,
        assigned_to: c.assigned_to,
        created_at: c.created_at,
        updated_at: c.updated_at,
        waiting_minutes: Math.max(
          0,
          Math.floor((now - c.created_at.getTime()) / 60_000)
        ),
        ...(() => {
          const { excerpt, truncated, hidden_text_removed } =
            redactForHandoff(inbound_text)
          return {
            text_excerpt: excerpt,
            text_truncated: truncated,
            hidden_text_removed,
          }
        })(),
      })),
    })
  } catch (e) {
    sendError(res, e)
  }
}
