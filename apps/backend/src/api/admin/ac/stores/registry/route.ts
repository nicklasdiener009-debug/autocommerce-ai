import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { STORE_STATUSES } from "../../../../../lib/store-registry"
import {
  provisionStoreWorkflow,
  registry,
} from "../../../../../workflows/store-registry"
import { page, parse, requireUser, sendError } from "../shared"

const listQuery = z.strictObject({
  status: z.enum(STORE_STATUSES).optional(),
  ...page,
})

/** GET /admin/ac/stores/registry?status&limit&offset — registry entries, oldest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(listQuery, req.query, res)
  if (!q) return
  try {
    const r = await registry(req.scope).listEntries(q)
    res.json({
      stores: r.entries,
      count: r.count,
      limit: q.limit,
      offset: q.offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/stores/registry {spec} (admin user): provisions a store in `draft`
 * or `staging`. 201 when the registry entry was created, 200 for a repeat of
 * the same spec, 409 `provisioning_invalid` with the preview's problems.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const body = parse(z.strictObject({ spec: z.unknown() }), req.body, res)
  if (!body) return
  const { result, errors } = await provisionStoreWorkflow(req.scope).run({
    input: { spec: body.spec, actor },
    throwOnError: false,
  })
  if (errors?.length) return sendError(res, errors[0].error)
  res.status(result.entry.created ? 201 : 200).json({
    store: result.entry.entry,
    profile: result.profile,
    plan: result.plan,
  })
}
