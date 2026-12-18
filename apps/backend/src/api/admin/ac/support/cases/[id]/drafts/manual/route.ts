import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { findProhibited } from "../../../../../../../../lib/support/draft"
import { notFound, parse } from "../../../../../lifecycle/shared"
import {
  manualDraftBody,
  pathId,
  requireUser,
  sendError,
  storeScope,
  support,
} from "../../../../shared"
import { SupportError } from "../../../../../../../../modules/support"

/** Template id of a draft a staff member wrote or edited by hand. */
export const MANUAL_TEMPLATE_ID = "staff_manual_v1"

/**
 * POST /admin/ac/support/cases/:id/drafts/manual {body, dry_run?}: a reply
 * draft written or edited by a signed-in admin user (AG-010-35). The same
 * copy check as generated drafts applies (no refund, discount or exception
 * promises, no action claims, no delivery dates, no unstored tracking
 * numbers): a failing text is 409 `draft_blocked` and nothing is stored.
 * `dry_run` only runs the check (200 `{ok, prohibited}`). The stored draft
 * is an `outbound_draft` that still needs approval; nothing is sent.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "support case")
  const b = parse(manualDraftBody, req.body, res)
  if (!b) return
  const prohibited = findProhibited(b.body)
  try {
    if (b.dry_run) {
      // Same 404 rule as the real write: the case must exist in this store.
      await support(req).getCase(store, id)
      res.json({ ok: prohibited.length === 0, prohibited })
      return
    }
    if (prohibited.length)
      throw new SupportError(
        "draft_blocked",
        409,
        `draft refused: ${prohibited.join(", ")}`
      )
    const stored = await support(req).addDraft(
      store,
      id,
      {
        body: b.body,
        template_id: MANUAL_TEMPLATE_ID,
        evidence_refs: [],
        tools_used: [],
      },
      [],
      { type: "admin", id: user }
    )
    res.status(201).json(stored)
  } catch (e) {
    sendError(res, e)
  }
}
