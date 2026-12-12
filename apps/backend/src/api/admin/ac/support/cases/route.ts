import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { classifyCase } from "../../../../../lib/support/pipeline"
import { parse } from "../../lifecycle/shared"
import {
  actorOf,
  caseBody,
  casesQuery,
  sendError,
  storeScope,
  support,
} from "../shared"
import { refuseDeletedUser } from "../../live-actor"

/** GET /admin/ac/support/cases[?status&category&priority&limit&offset]: the store's cases, newest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const q = parse(casesQuery, req.query, res)
  if (!q) return
  const { limit, offset, ...filter } = q
  try {
    res.json({
      ...(await support(req).listCases(store, filter, { limit, offset })),
      limit,
      offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}

/** POST /admin/ac/support/cases {market?, language, channel, body}: manual intake. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!(await refuseDeletedUser(req, res))) return
  const store = await storeScope(req, res)
  if (!store) return
  const body = parse(caseBody, req.body, res)
  if (!body) return
  try {
    const actor = actorOf(req)
    const created = await support(req).createCase(store, body, actor)
    // Auto-classify at intake: a case never sits in `new`. A failure leaves it
    // escalated for review (never auto-handled). If even that fails, the case
    // is still returned (201, so a retry cannot duplicate it) and the
    // support-intake-sweep job escalates it later.
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
    const fail = (stage: string, e: unknown) =>
      logger.warn(
        `support.intake_${stage}_failed case_id=${created.id} error=${e instanceof Error ? e.name : "unknown"}`
      )
    let result = created
    try {
      result = await classifyCase(support(req), store, created.id, actor)
    } catch (e) {
      fail("classify", e)
      try {
        result = await support(req).escalateCase(
          store,
          created.id,
          ["manual_review"],
          actor
        )
      } catch (e2) {
        fail("escalate", e2)
      }
    }
    res.status(201).json({ case: result })
  } catch (e) {
    sendError(res, e)
  }
}
