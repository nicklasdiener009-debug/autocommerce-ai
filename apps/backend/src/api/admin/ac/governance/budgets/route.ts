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
  try {
    res.status(201).json({
      budget: await governance(req).setBudgetLimit(req.body as never, user),
    })
  } catch (e) {
    sendError(res, e)
  }
}
