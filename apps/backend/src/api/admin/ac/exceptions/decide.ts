import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ROUTE_ID, notFound, parse } from "../lifecycle/shared"
import { requireUser, sendError } from "../finance/shared"
import { decisionBody, exceptions } from "./shared"

/** Shared handler of POST /admin/ac/exceptions/:id/(resolve|dismiss|note); admin user only. */
export async function decide(
  req: MedusaRequest,
  res: MedusaResponse,
  action: "resolve" | "dismiss" | "note"
) {
  const user = await requireUser(req, res)
  if (!user) return
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "exception")
  const body = parse(decisionBody, req.body, res)
  if (!body) return
  const actor = { type: "admin" as const, id: user }
  try {
    const service = exceptions(req)
    if (action === "note") {
      res.status(201).json({ event: await service.addNote(id, body, actor) })
    } else {
      const exception =
        action === "resolve"
          ? await service.resolve(id, body, actor)
          : await service.dismiss(id, body, actor)
      res.json({ exception })
    }
  } catch (e) {
    sendError(res, e)
  }
}
