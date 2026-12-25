import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import { liveAdminActor } from "../admin/ac/live-actor"
import { adminMutationAudit } from "../admin/ac/audit"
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

/**
 * Core admin writes (B119-03, B168-04): one audit record per write, logged
 * AND persisted to the insert-only admin_audit table through the same
 * adminMutationAudit used for /admin/ac/* (refunds, captures and cancels on
 * Medusa's own routes were only a log line before). /admin/ac/* writes are
 * recorded by the ADMIN_AC_PATH entry already, so they are skipped here.
 */
export function adminWriteAudit(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
): void {
  const rawPath = String(req.originalUrl ?? req.path).split("?")[0]
  if (rawPath.startsWith("/admin/ac/")) {
    next()
    return
  }
  adminMutationAudit(req, res, next)
}

/**
 * B168-04: secret API keys have no scopes in Medusa, so a leaked key is full
 * admin. Money and stock writes (the order-money-lock routes: orders,
 * payments, payment collections, fulfillments) refuse API keys unless the
 * key id is named in ADMIN_MONEY_API_KEY_IDS (comma list, default empty).
 * Admin users (session or bearer) are not affected.
 */
export function moneyApiKeyIds(
  env: Record<string, string | undefined> = process.env
): Set<string> {
  return new Set(
    String(env.ADMIN_MONEY_API_KEY_IDS ?? "")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean)
  )
}

export function refuseApiKeyMoneyWrite(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
): void {
  const auth = (
    req as MedusaRequest & {
      auth_context?: { actor_id?: string; actor_type?: string }
    }
  ).auth_context
  if (
    auth?.actor_type === "api-key" &&
    !moneyApiKeyIds().has(String(auth.actor_id ?? ""))
  ) {
    res.status(403).json({
      code: "api_key_not_allowed",
      message: "money actions need a signed-in admin user",
    })
    return
  }
  next()
}

/**
 * IR-W2-210 M1a: Medusa secret API keys are unscoped, and `GET/POST
 * /admin/invites` returns the invite `token` (checked in Medusa 2.23.1
 * query-config). A leaked key could invite a new admin, accept the invite
 * and hold a session that passes every API-key refusal. Identity writes
 * (invites, users, API keys) therefore refuse every key, also one listed in
 * ADMIN_MONEY_API_KEY_IDS. Accepting an invite uses the invite token, not
 * an API key, and keeps working.
 */
export function refuseApiKeyIdentityWrite(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
): void {
  const auth = (
    req as MedusaRequest & {
      auth_context?: { actor_id?: string; actor_type?: string }
    }
  ).auth_context
  if (auth?.actor_type === "api-key") {
    res.status(403).json({
      code: "api_key_not_allowed",
      message:
        "admin users, invites and API keys are managed by a signed-in admin user",
    })
    return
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
