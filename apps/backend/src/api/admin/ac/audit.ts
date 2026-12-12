import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../../lib/log"

/**
 * Admin audit trail (B128-03). One structured `admin.mutation` line for every
 * POST/PUT/PATCH/DELETE under /admin/ac, written when the response finishes:
 * actor, store, route pattern, the ids in the path, and the HTTP status.
 * Never the body, query values other than store_id, headers or tokens;
 * formatLog drops unsafe or secret-like values. Registered once on
 * ADMIN_AC_PATH in middlewares.ts, so a new admin mutation is covered by
 * construction (route enumeration test: __tests__/audit-coverage.unit.spec.ts).
 * Domain records (governance audit, support cases, ledger...) stay as they are.
 */
export const AUDITED_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const

const ID_SEGMENT = /^[a-z]{1,12}_[A-Za-z0-9]{6,}$|^[0-9a-f-]{16,}$/i
const STORE_ID = /^[A-Za-z0-9_-]{1,128}$/

/**
 * `/admin/ac/suppliers/sup_123/sync` -> `admin.ac.suppliers.:id.sync`
 * (dots, because log values may not hold a slash).
 */
export function routePattern(url: string): string {
  const path = url.split("?")[0]
  return path
    .split("/")
    .filter(Boolean)
    .map((s) => (ID_SEGMENT.test(s) ? ":id" : s))
    .join(".")
}

function pathIds(url: string): string {
  return url
    .split("?")[0]
    .split("/")
    .filter((s) => ID_SEGMENT.test(s))
    .join(":")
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
      try {
        const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
          info(m: string): void
        }
        logger.info(
          formatLog("admin", "admin.mutation", {
            actor_type: auth?.actor_type ?? "unknown",
            actor_id: auth?.actor_id ?? "unknown",
            method: req.method,
            route: routePattern(url),
            ids: pathIds(url),
            store_id: storeOf(req),
            status: res.statusCode,
          })
        )
      } catch {
        // an audit line must never affect the response
      }
    })
  } catch {
    // never block the request
  }
  next()
}
