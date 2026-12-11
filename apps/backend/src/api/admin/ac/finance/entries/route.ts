import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parse } from "../../lifecycle/shared"
import {
  entriesQuery,
  entryBody,
  ledger,
  requireUser,
  sendError,
  adminKey,
} from "../shared"

/**
 * GET /admin/ac/finance/entries?store_id&order_id&supplier_order_id&kind&status&from&to&limit&offset
 * Entries of one store, newest first. With `order_id`, also the pure totals
 * of that order (estimated, pending and confirmed kept apart).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(entriesQuery, req.query, res)
  if (!q) return
  try {
    const service = ledger(req)
    const { entries, count } = await service.listEntries(q)
    const totals = q.order_id
      ? await service.orderTotals(q.store_id, q.order_id)
      : undefined
    res.json({
      entries,
      count,
      limit: q.limit,
      offset: q.offset,
      ...(totals ? { totals } : {}),
    })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/finance/entries (admin user)
 * `{kind: "adjustment", ...}` or `{kind: "correction", corrects_entry_id, ...}`.
 * 201 when written, 200 for a repeat of the same idempotency key, 409 when
 * that key was used for something else.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const body = parse(entryBody, req.body, res)
  if (!body) return
  try {
    const service = ledger(req)
    // SEC-0915-15: admin keys live in their own namespace, so an admin can
    // never take a key a system writer will use.
    const idempotency_key = adminKey(body.store_id, body.idempotency_key)
    const result =
      body.kind === "adjustment"
        ? await service.record({
            ...body,
            idempotency_key,
            source: "admin",
            recorded_by: user,
          })
        : await service.correct({
            ...body,
            idempotency_key,
            source: "admin",
            recorded_by: user,
          })
    res.status(result.created ? 201 : 200).json(result)
  } catch (e) {
    sendError(res, e)
  }
}
