import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { consentStatusBody, marketing, run } from "../../shared"

/** POST /admin/ac/marketing/consent/status {subject_keys}: consent status and suppression per subject key. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await run(req, res, { body: consentStatusBody }, async (ctx, body) => {
    const svc = marketing(req)
    const statuses = await svc.consentStatuses(ctx.store_id, body.subject_keys, "marketing_email")
    const suppressed = await svc.suppressedKeys(ctx.store_id, body.subject_keys)
    return {
      subjects: [...new Set(body.subject_keys)].sort().map((k) => ({
        subject_key: k,
        consent: statuses.get(k) ?? null,
        suppressed: suppressed.has(k),
      })),
    }
  })
}
