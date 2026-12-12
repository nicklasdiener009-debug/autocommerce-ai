import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { AuditRow } from "../../../../../modules/governance/service"
import {
  collect,
  ledgerRow,
  matches,
  mergePage,
  publicationRow,
  switchRow,
} from "../../../../../lib/governance/audit-feed"
import { FINANCE_LEDGER_MODULE } from "../../../../../modules/finance-ledger"
import type FinanceLedgerModuleService from "../../../../../modules/finance-ledger/service"
import { STORE_LAUNCH_MODULE } from "../../../../../modules/store-launch"
import type StoreLaunchModuleService from "../../../../../modules/store-launch/service"
import type { StoreProfileAudited } from "../../../../../modules/store-launch/service"
import {
  auditQuery,
  governance,
  parse,
  requireStore,
  requireUser,
  sendError,
} from "../shared"

/**
 * GET /admin/ac/governance/audit?store_id=<id|global>[&actor_id&actor_type
 * &action&from&to&limit&offset]: read-only audit trail, newest first. A
 * signed-in admin user and a store scope are required (API key 403, no scope
 * 400 store_required); rows of other stores are never returned. Governance
 * rows come from the governance service; ledger and store rows through their
 * own modules' services, merged here.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(auditQuery, req.query, res)
  if (!q) return
  if (!(await requireUser(req, res))) return
  const scope = requireStore(q, res)
  if (!scope) return
  if (q.from && q.to && q.from > q.to) {
    res
      .status(400)
      .json({ code: "invalid_request", message: "from must not be after to" })
    return
  }
  try {
    const need = q.offset + q.limit
    const f = {
      actor_id: q.actor_id,
      actor_type: q.actor_type,
      action: q.action,
      from: q.from,
      to: q.to,
    }
    const lists = [
      await governance(req).listAuditLog({
        ...f,
        store_id: scope.store_id,
        limit: need,
        offset: 0,
      }),
    ]
    // Ledger and store rows exist per store only; global has none.
    if (scope.store_id !== null) {
      const sid = scope.store_id
      const ledger = req.scope.resolve<FinanceLedgerModuleService>(
        FINANCE_LEDGER_MODULE
      )
      const launch =
        req.scope.resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
      lists.push(
        await collect(
          async (offset) =>
            (
              await ledger.listEntries({
                store_id: sid,
                from: q.from,
                to: q.to,
                limit: 200,
                offset,
              })
            ).entries,
          200,
          ledgerRow,
          f,
          need
        ),
        await collect(
          async (offset) =>
            (
              await launch.listPublicationEvents(
                { store_id: sid },
                { limit: 100, offset }
              )
            ).events,
          100,
          publicationRow,
          f,
          need
        )
      )
      const sw = ((await launch.listStores()) as StoreProfileAudited[])
        .filter((s) => s.id === sid)
        .map(switchRow)
        .filter((r) => r !== null && matches(r, f))
      lists.push(sw as AuditRow[])
    }
    res.json({
      entries: mergePage(lists, q.offset, q.limit),
      limit: q.limit,
      offset: q.offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}
