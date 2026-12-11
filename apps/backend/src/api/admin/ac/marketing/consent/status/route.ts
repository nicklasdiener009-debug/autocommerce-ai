import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { consentStatusBody, marketing, run } from "../../shared"
import { resolveMailer } from "../../../../../../workflows/marketing-ops/sources"

/**
 * POST /admin/ac/marketing/consent/status {subject_keys}: consent status and
 * suppression per subject key. Simulated consent (SEC-W2-02) counts only while
 * mail is mock, and the answer says so with `simulated`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await run(req, res, { body: consentStatusBody }, async (ctx, body) => {
    const svc = marketing(req)
    const simulated = resolveMailer(req.scope).kind === "mock"
    const statuses = await svc.consentStatuses(
      ctx.store_id,
      body.subject_keys,
      "marketing_email",
      simulated
    )
    const suppressed = await svc.suppressedKeys(ctx.store_id, body.subject_keys)
    return {
      simulated,
      subjects: [...new Set(body.subject_keys)].sort().map((k) => ({
        subject_key: k,
        consent: statuses.get(k) ?? null,
        suppressed: suppressed.has(k),
      })),
    }
  })
}
