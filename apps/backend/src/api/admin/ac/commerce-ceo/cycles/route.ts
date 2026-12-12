import { randomUUID } from "node:crypto"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { runOperatingCycle } from "../../../../../workflows/commerce-ceo/workflow"
import {
  ceo,
  cycleBody,
  cyclesQuery,
  parse,
  requireUser,
  sendError,
  storeQuery,
  scoped,
} from "../shared"

/** GET /admin/ac/commerce-ceo/cycles?store_id[&status&limit&offset]. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = await scoped(req, res, cyclesQuery)
  if (!q) return
  try {
    const { store_id, limit, offset, ...filter } = q
    res.json(await ceo(req).listCycles(store_id, filter, { limit, offset }))
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/commerce-ceo/cycles?store_id {idempotency_key?, max_steps?,
 * max_runtime_ms?}: runs one bounded operating cycle now (6.8) and returns
 * its end state. Admin user only. 409 `cycle_running` while another cycle of
 * the store runs; the same key returns the first cycle (200).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  // Actor first (AG-015-27): an API key or a deleted user gets 403 before the query or body is read.
  const user = await requireUser(req, res)
  if (!user) return
  const q = await scoped(req, res, storeQuery)
  if (!q) return
  const b = parse(cycleBody, req.body, res)
  if (!b) return
  const idempotency_key = `manual:${b.idempotency_key ?? randomUUID()}`
  try {
    const { cycle, created } = await runOperatingCycle(
      req.scope,
      {
        store_id: q.store_id,
        kind: "manual",
        idempotency_key,
        max_steps: b.max_steps,
        max_runtime_ms: b.max_runtime_ms,
      },
      user
    )
    res.status(created ? 201 : 200).json({ cycle })
  } catch (e) {
    sendError(res, e)
  }
}
