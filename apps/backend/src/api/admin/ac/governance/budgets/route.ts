import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  budgetsQuery,
  governance,
  parse,
  requireUser,
  sendError,
} from "../shared"

/** GET /admin/ac/governance/budgets[?category&mode&store_id&limit&offset]. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(budgetsQuery, req.query, res)
  if (!q) return
  try {
    res.json({
      budgets: await governance(req).listBudgets(q),
      limit: q.limit,
      offset: q.offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/governance/budgets {category, mode?, store_id?, period,
 * period_start, currency, limit_minor, decision_ref?}: a new limit version
 * (6.4), admin user only. The real ai limit above 0 needs an owner decision.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const body = (req.body ?? {}) as Record<string, unknown>
  try {
    // B168-04b (lead DEC): a real limit with an owner decision_ref is a
    // raise or a new spending account (both need the ref), so it waits 15
    // minutes and the typed phrase (approvals/:id/confirm-change). Lowering
    // or keeping a limit, and simulation budgets, apply at once.
    if (body.decision_ref && body.mode !== "simulation") {
      res.status(202).json({
        pending_change: await governance(req).requestCriticalChange(
          "budget_raise",
          body,
          user
        ),
      })
      return
    }
    res.status(201).json({
      budget: await governance(req).setBudgetLimit(body as never, user),
    })
  } catch (e) {
    sendError(res, e)
  }
}
