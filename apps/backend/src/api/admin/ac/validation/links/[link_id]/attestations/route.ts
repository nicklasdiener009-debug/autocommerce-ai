import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { addAttestation } from "../../../../../../../lib/validation/run/run"
import { ROUTE_ID, notFound, parse } from "../../../../lifecycle/shared"
import { attestationBody, deps, requireUser, sendError } from "../../../shared"

/**
 * POST /admin/ac/validation/links/:link_id/attestations
 * {kind, decision, reason_code, catalogue_hash}. The hash is the one the
 * admin looked at; 409 when the content has changed since.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const link_id = req.params.link_id ?? ""
  if (!ROUTE_ID.test(link_id)) return notFound(res, "link")
  const body = parse(attestationBody, req.body, res)
  if (!body) return
  try {
    const attestation = await addAttestation(
      deps(req),
      { ...body, link_id },
      user
    )
    res.status(201).json({ attestation })
  } catch (e) {
    sendError(res, e)
  }
}
