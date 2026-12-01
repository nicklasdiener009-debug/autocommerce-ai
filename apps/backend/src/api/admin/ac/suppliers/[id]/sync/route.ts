import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  errorCode,
  executeRun,
} from "../../../../../../lib/supplier/orchestrator/run"
import type { StoredRun } from "../../../../../../lib/supplier/orchestrator/store"
import {
  deps,
  notFound,
  parseBody,
  sendError,
  syncBody,
  validSupplierId,
} from "../../shared"

/**
 * POST /admin/ac/suppliers/:id/sync { kind, domain?, content?, confirm_updates? }.
 * Answers 202 with the run ID as soon as the run is recorded and keeps it
 * running in the background (security review L3); read the report at
 * GET /admin/ac/suppliers/runs/:run_id. A run that cannot start answers
 * at once: 409 `sync_in_progress` while another run of the supplier and
 * domain holds the lock, 404/400/409/503 for the other start errors.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!validSupplierId(req.params.id)) return notFound(res)
  const body = parseBody(syncBody, req, res)
  if (!body) return
  const d = deps(req)
  let started!: (run: StoredRun) => void
  const startedP = new Promise<StoredRun>((r) => (started = r))
  const done = executeRun(
    d,
    {
      supplier_id: req.params.id,
      kind: body.kind,
      domain: body.domain,
      trigger: "manual",
      upload: body.content,
      confirm_updates: body.confirm_updates,
    },
    { onStarted: started }
  )
  try {
    const run = await Promise.race([startedP, done])
    res.status(202).json({
      run: {
        id: run.id,
        supplier_id: run.supplier_id,
        domain: run.domain,
        kind: run.kind,
        status: "running",
        started_at: run.started_at,
      },
      report: `/admin/ac/suppliers/runs/${run.id}`,
    })
  } catch (e) {
    sendError(res, e)
    return
  }
  done.catch((e) =>
    d.logger.warn("supplier_sync.background_run_failed", {
      supplier_id: req.params.id,
      code: errorCode(e),
    })
  )
}
