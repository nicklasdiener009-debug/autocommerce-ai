import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { runImport } from "../../../../modules/catalogue-import/lib/run"
import { importBodySchema } from "./shared"

/**
 * POST /admin/ac/catalogue-import (admin authentication by Medusa for every
 * /admin route). Preview unless `apply: true`. The plan is always computed
 * from fresh state; a preview result is never accepted from the client.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = importBodySchema.safeParse(req.body)
  if (!body.success) {
    const issue = body.error.issues[0]
    res.status(400).json({
      code: "invalid_request",
      message: `${issue.path.join(".") || "body"}: ${issue.message}`,
    })
    return
  }
  const report = await runImport(req.scope, body.data)
  const status =
    report.fatal?.code === "import_in_progress" ? 409 : report.fatal ? 400 : 200
  res.status(status).json({ report })
}
