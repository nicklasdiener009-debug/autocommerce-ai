import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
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

/** True only when the password signs in as exactly this admin user. */
export async function verifyStepUp(
  scope: Scope,
  user_id: string,
  password: string
): Promise<boolean> {
  try {
    const [user] = await scope
      .resolve(Modules.USER)
      .listUsers({ id: user_id }, { take: 1 })
    if (!user?.email) return false
    const r = await scope.resolve(Modules.AUTH).authenticate("emailpass", {
      url: "",
      headers: {},
      query: {},
      body: { email: user.email, password },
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

/** Answers 401 and returns false unless the password checks out. */
export async function stepUp(
  req: MedusaRequest,
  res: MedusaResponse,
  user_id: string,
  password: string | undefined
): Promise<boolean> {
  if (!password) {
    res.status(401).json({
      code: "step_up_required",
      message: "enter your password again to confirm",
    })
    return false
  }
  if (!(await verifyStepUp(req.scope, user_id, password))) {
    res.status(401).json({
      code: "step_up_failed",
      message: "the password check failed",
    })
    return false
  }
  return true
}

/**
 * The two durable audit rows of a successful self-confirm: the step-up and
 * the confirmation, both `method = SELF_CONFIRM`, route
 * `self_confirmed.<kind>.<phase>`, the subject id in path_ids.
 */
export async function recordSelfConfirm(
  req: MedusaRequest,
  r: {
    kind:
      | "approval"
      | "critical_change"
      | "support_draft"
      | "marketing_plan"
      | "marketing_creative"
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
