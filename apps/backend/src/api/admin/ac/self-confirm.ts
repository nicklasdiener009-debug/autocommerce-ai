import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import {
  checkLimit,
  clientIpKey,
  peekLimit,
  sendRateLimited,
} from "../../../lib/rate-limit"
import {
  authFailIdentifierIpLimiter,
  authFailIdentifierLimiter,
  authIpLimiter,
  loginIdentifier,
} from "../../guards/public-abuse"
import { persistAudit } from "./audit"

/**
 * Step-up and audit for single-owner self-confirm (B168-04b, lead DEC,
 * IR-W2-210 H1). Rules (cooling-off, delay, phrases) are in
 * src/lib/governance/self-confirm.ts; docs/security/admin-auth.md.
 *
 * Step-up: the signed-in admin types their password again in the confirm
 * request itself, so the check is bound to that one request id and happens
 * no earlier than the cooling-off allows (the service refuses before then).
 * The password is never stored, logged or echoed; the audit middleware
 * records no body.
 */

/** admin_audit.method of the two rows that flag a self-confirm. */
export const SELF_CONFIRM_METHOD = "SELF_CONFIRM"

/** Optional in the schema so a missing password answers 401, not 400. */
export const stepUpPassword = z.string().min(1).max(256).optional()

type Scope = MedusaRequest["scope"]

export type SelfConfirmKind =
  | "approval"
  | "critical_change"
  | "support_draft"
  | "marketing_plan"
  | "marketing_creative"
  | "lifecycle_approval"
  | "api_key_create"
  | "invite_create"

export type StepUpSubject = {
  user_id: string
  kind: SelfConfirmKind
  subject_id: string
  store_id: string | null
}

export type StepUpResult =
  | { ok: true }
  | { ok: false; status: 401 }
  | { ok: false; status: 429; retryAfterSeconds: number }

type Logger = { warn(m: string): void }

function loggerOf(scope: Scope): Logger | undefined {
  try {
    return scope.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  } catch {
    return undefined
  }
}

/** True only when the password signs in as exactly this admin user. */
async function passwordMatches(
  scope: Scope,
  user_id: string,
  email: string,
  password: string
): Promise<boolean> {
  try {
    const r = await scope.resolve(Modules.AUTH).authenticate("emailpass", {
      url: "",
      headers: {},
      query: {},
      body: { email, password },
      protocol: "https",
    })
    return Boolean(
      r.success &&
      (r.authIdentity?.app_metadata as { user_id?: unknown } | undefined)
        ?.user_id === user_id
    )
  } catch {
    return false
  }
}

async function userEmail(
  scope: Scope,
  user_id: string
): Promise<string | null> {
  try {
    const [user] = await scope
      .resolve(Modules.USER)
      .listUsers({ id: user_id }, { take: 1 })
    return user?.email ? String(user.email) : null
  } catch {
    return null
  }
}

/**
 * The step-up password check behind the login brute-force protection
 * (IR-W2-221 H1). It shares the login counters, so step-up neither sidesteps
 * a login lockout nor adds a budget of its own:
 * - every attempt counts against the per-IP `auth_ip` limit (as a login does);
 * - an account over its failure limit (per identifier+IP or per identifier,
 *   key `user:<email>`) gets 429 before the password is checked, even with
 *   the right password;
 * - a wrong password counts against both failure limits and writes an
 *   admin_audit row `self_confirmed.<kind>.step_up_failed` (status 401, no
 *   password, no email).
 * Limiter store down: refused (fail closed), like login.
 */
export async function checkStepUp(
  req: MedusaRequest,
  s: StepUpSubject,
  password: string
): Promise<StepUpResult> {
  const logger = loggerOf(req.scope)
  const ip = clientIpKey(req)
  const ipHit = await checkLimit(authIpLimiter, ip, logger)
  if (!ipHit.allowed)
    return {
      ok: false,
      status: 429,
      retryAfterSeconds: ipHit.retryAfterSeconds,
    }
  const email = await userEmail(req.scope, s.user_id)
  const id = email ? loginIdentifier("user", email) : `user_id:${s.user_id}`
  const pairs = [
    [authFailIdentifierIpLimiter, `${id}|${ip}`],
    [authFailIdentifierLimiter, id],
  ] as const
  for (const [limiter, key] of pairs) {
    const d = await peekLimit(limiter, key, logger)
    if (!d.allowed)
      return { ok: false, status: 429, retryAfterSeconds: d.retryAfterSeconds }
  }
  if (email && (await passwordMatches(req.scope, s.user_id, email, password)))
    return { ok: true }
  for (const [limiter, key] of pairs)
    await checkLimit(limiter, key, logger).catch(() => undefined)
  await persistAudit(req, {
    actor_type: "user",
    actor_id: s.user_id,
    method: SELF_CONFIRM_METHOD,
    route: `self_confirmed.${s.kind}.step_up_failed`,
    ids: s.subject_id,
    store_id: s.store_id,
    status: 401,
  })
  return { ok: false, status: 401 }
}

/** Answers 401/429 and returns false unless the password checks out. */
export async function stepUp(
  req: MedusaRequest,
  res: MedusaResponse,
  s: StepUpSubject,
  password: string | undefined
): Promise<boolean> {
  if (!password) {
    res.status(401).json({
      code: "step_up_required",
      message: "enter your password again to confirm",
    })
    return false
  }
  const r = await checkStepUp(req, s, password)
  if (r.ok) return true
  if (r.status === 429) {
    sendRateLimited(res, r.retryAfterSeconds)
    return false
  }
  res.status(401).json({
    code: "step_up_failed",
    message: "the password check failed",
  })
  return false
}

/**
 * The two durable audit rows of a successful self-confirm: the step-up and
 * the confirmation, both `method = SELF_CONFIRM`, route
 * `self_confirmed.<kind>.<phase>`, the subject id in path_ids.
 */
export async function recordSelfConfirm(
  req: MedusaRequest,
  r: {
    kind: SelfConfirmKind
    subject_id: string
    actor_id: string
    store_id: string | null
    status: number
  }
): Promise<void> {
  for (const phase of ["step_up", "confirmed"]) {
    await persistAudit(req, {
      actor_type: "user",
      actor_id: r.actor_id,
      method: SELF_CONFIRM_METHOD,
      route: `self_confirmed.${r.kind}.${phase}`,
      ids: r.subject_id,
      store_id: r.store_id,
      status: r.status,
    })
  }
}
