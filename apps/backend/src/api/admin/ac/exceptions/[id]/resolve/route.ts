import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { decide } from "../../decide"

/** POST /admin/ac/exceptions/:id/resolve {store_id, note_code} (admin user). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  return decide(req, res, "resolve")
}
