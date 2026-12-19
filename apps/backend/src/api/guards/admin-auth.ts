import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import { liveAdminActor } from "../admin/ac/live-actor"
import { passwordProblem } from "../../lib/auth/password-policy"

/**
 * Admin auth hardening (B119-03, review IR-W2-105).
 *
 * Every Medusa admin route, core ones included: a user token or session of a
 * user that no longer exists gets 403 (until now only /admin/ac checked, so a
 * removed admin kept core access, orders and refunds included, until the
 * JWT or session expired). Medusa's `authenticate` runs before app
 * middlewares on /admin, so `auth_context` is set here. The invite accept
 * route is skipped: it authenticates an unregistered identity on purpose.
 */
const UNREGISTERED_OK = /^\/admin\/invites\/accept\/?$/
/**
 * Medusa core admin routes that export AUTHENTICATE = false (public by
 * design; the dashboard reads them before login). Without credentials they
 * pass untouched; with credentials the live-user check still applies.
 * Read-only GET only (B171-13: the e2e admin smoke got 401 here).
 */
const PUBLIC_CORE_GET = /^\/admin\/feature-flags\/?$/

export async function liveAdminUser(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
): Promise<void> {
  const path = String(req.originalUrl ?? req.path).split("?")[0]
  if (UNREGISTERED_OK.test(path) || path.startsWith("/admin/ac/")) {
    // /admin/ac has its own liveAdminActor (same check, no second lookup).
    next()
    return
  }
  if (
    req.method === "GET" &&
    PUBLIC_CORE_GET.test(path) &&
    !(req as MedusaRequest & { auth_context?: unknown }).auth_context
  ) {
    next()
    return
  }
  await liveAdminActor(req, res, next)
}

const WRITE = new Set(["POST", "PUT", "PATCH", "DELETE"])

/**
 * The route path with ids kept (they are identifiers), no query string,
 * segments joined by "." so the log's identifier filter keeps it
 * (`admin.orders.order_1.cancel`); anything else is redacted by formatLog.
 */
export function auditPath(url: string): string {
  return url.split("?")[0].split("/").filter(Boolean).join(".").slice(0, 120)
}

/**
 * One structured log line per admin write, core routes included: who
 * (actor type and id, never an e-mail), what (method, path) and the outcome
 * (status). Identifiers only (`formatLog` drops anything else), so no body,
 * query string, IP or user agent is ever logged. Kept with the access log
 * under the log retention rule.
 */
export function adminWriteAudit(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
): void {
  // /admin/ac/* writes are already recorded (persisted) by adminMutationAudit.
  const rawPath = String(req.originalUrl ?? req.path).split("?")[0]
  if (!WRITE.has(req.method) || rawPath.startsWith("/admin/ac/")) {
    next()
    return
  }
  type Logger = { info(m: string): void }
  let logger: Logger | undefined
  try {
    logger = req.scope?.resolve<Logger>(ContainerRegistrationKeys.LOGGER)
  } catch {
    logger = undefined
  }
  if (logger) {
    const log = logger
    const auth = (
      req as MedusaRequest & {
        auth_context?: { actor_id?: string; actor_type?: string }
      }
    ).auth_context
    const path = auditPath(String(req.originalUrl ?? req.path))
    res.on("finish", () => {
      log.info(
        formatLog("admin_audit", "write", {
          actor_type: auth?.actor_type ?? "none",
          actor_id: auth?.actor_id || "none",
          method: req.method,
          path,
          status: res.statusCode,
        })
      )
    })
  }
  next()
}

/**
 * Password policy on the routes that set a password (B138-01): register
 * (invite flow) and update (reset). Refuses with 400 and a code only; the
 * password and the e-mail are never echoed or logged.
 */
export function passwordPolicy(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
): void {
  // Fail closed: only the decoded customer actor keeps Medusa's own rules
  // (req.params is percent-decoded, so us%65r cannot dodge the policy).
  const actor = String(
    (req.params as { actor_type?: unknown } | undefined)?.actor_type ?? ""
  )
  if (actor === "customer") {
    next()
    return
  }
  const body = (req.body ?? {}) as { password?: unknown; email?: unknown }
  const problem = passwordProblem(
    body.password,
    typeof body.email === "string" ? body.email : undefined
  )
  if (problem) {
    res.status(400).json({
      type: "invalid_data",
      code: "weak_password",
      reason: problem,
      message: "Password does not meet the policy (12 to 128 characters)",
    })
    return
  }
  next()
}
