import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../../lib/log"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionPort,
} from "../../../lib/ops/exception-port"

/**
 * Admin audit trail (B128-03). One structured `admin.mutation` line for every
 * POST/PUT/PATCH/DELETE under /admin/ac, written when the response finishes:
 * actor, store, route pattern, the ids in the path, and the HTTP status.
 * Never the body, query values other than store_id, headers or tokens;
 * formatLog drops unsafe or secret-like values. Registered once on
 * ADMIN_AC_PATH in middlewares.ts, so a new admin mutation is covered by
 * construction (route enumeration test: __tests__/audit-coverage.unit.spec.ts).
 * Domain records (governance audit, support cases, ledger...) stay as they are.
 * B130-01: the same record is also written to the insert-only `admin_audit`
 * table (module admin_audit). That write never fails the request; if it fails
 * an owner exception is opened (dedupe key admin_audit_write_failed).
 */
export const AUDITED_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const
/**
 * IR-W2-210 M2: the audit row is written before Medusa validates the path,
 * into an insert-only table, so route and path ids are capped.
 */
export const AUDIT_FIELD_MAX = 200
const cap = (v: string) => v.slice(0, AUDIT_FIELD_MAX)

const ID_SEGMENT = /^[a-z]{1,12}_[A-Za-z0-9]{6,}$|^[0-9a-f-]{16,}$/i
const STORE_ID = /^[A-Za-z0-9_-]{1,128}$/

/**
 * `/admin/ac/suppliers/sup_123/sync` -> `admin.ac.suppliers.:id.sync`
 * (dots, because log values may not hold a slash).
 */
export function routePattern(url: string): string {
  const path = url.split("?")[0]
  return cap(
    path
      .split("/")
      .filter(Boolean)
      .map((s) => (ID_SEGMENT.test(s) ? ":id" : s))
      .join(".")
  )
}

function pathIds(url: string): string {
  return cap(
    url
      .split("?")[0]
      .split("/")
      .filter((s) => ID_SEGMENT.test(s))
      .join(":")
  )
}

function storeOf(req: MedusaRequest): string | null {
  const body = req.body as { store_id?: unknown } | undefined
  const q = req.query as { store_id?: unknown } | undefined
  for (const v of [body?.store_id, q?.store_id]) {
    if (typeof v === "string" && STORE_ID.test(v)) return v
  }
  return null
}

export function adminMutationAudit(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
): void {
  try {
    if (!(AUDITED_METHODS as readonly string[]).includes(req.method)) {
      return next()
    }
    const url = req.originalUrl ?? req.url ?? ""
    const auth = (
      req as MedusaRequest & {
        auth_context?: { actor_id?: string; actor_type?: string }
      }
    ).auth_context
    res.once("finish", () => {
      const record = {
        actor_type: auth?.actor_type ?? "unknown",
        actor_id: auth?.actor_id ?? "unknown",
        method: req.method,
        route: routePattern(url),
        ids: pathIds(url),
        store_id: storeOf(req),
        status: res.statusCode,
      }
      try {
        const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
          info(m: string): void
        }
        logger.info(formatLog("admin", "admin.mutation", record))
      } catch {
        // an audit line must never affect the response
      }
      void persistAudit(req, record)
    })
  } catch {
    // never block the request
  }
  next()
}

export type AuditRecord = {
  actor_type: string
  actor_id: string
  method: string
  route: string
  ids: string
  store_id: string | null
  status: number
}

/** Writes the durable row; on failure opens an owner exception. Never throws. */
export async function persistAudit(
  req: MedusaRequest,
  r: AuditRecord
): Promise<void> {
  try {
    const svc = req.scope.resolve("admin_audit") as {
      createAdminAudits(d: Record<string, unknown>): Promise<unknown>
    }
    await svc.createAdminAudits({
      actor_type: r.actor_type,
      actor_id: r.actor_id,
      method: r.method,
      route: cap(r.route),
      path_ids: cap(r.ids),
      store_id: r.store_id,
      status: r.status,
      occurred_at: new Date(),
    })
  } catch {
    try {
      const port = req.scope.resolve(EXCEPTION_PORT_KEY) as ExceptionPort
      await port.open({
        kind: "risk_review",
        severity: "high",
        store_id: r.store_id ?? "platform",
        subject_type: "admin_audit",
        subject_id: "write",
        dedupe_key: "admin_audit_write_failed",
        reason_code: "admin_audit_write_failed",
        evidence: { route: r.route, method: r.method },
        responsible_role: "owner",
        recommended_action:
          "Check the database and the admin_audit table; an admin action was not recorded durably (it is in the log line).",
        retry_eligible: false,
        approval_required: false,
      })
    } catch {
      // nothing more can be done; the log line still exists
    }
  }
}
