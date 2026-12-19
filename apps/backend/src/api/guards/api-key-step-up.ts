import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"

/**
 * Secret API keys only with a password step-up (IR-W2-268 M1). A secret key
 * acts as an agent (actorOf stores it as actor_type "agent"), and an agent's
 * launch or publication request is approved by the owner in one step. With
 * Medusa's own `POST /admin/api-keys` a stolen admin session could mint a
 * key, request an approval with it and approve that request at once,
 * skipping the phrase, the 15 minutes and the password that the owner's own
 * request needs. Medusa's body validator is strict and runs first, so the
 * core route cannot carry a password: it refuses `type: "secret"` with 403
 * `secret_key_needs_step_up`, and secret keys are created with
 * `POST /admin/ac/api-keys {title, password}` instead. Publishable
 * (storefront) keys stay on the core route.
 */
export function refuseCoreSecretApiKeyCreate(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
): void {
  const type = (req.body as { type?: unknown } | undefined)?.type
  if (type === "publishable") return next()
  res.status(403).json({
    code: "secret_key_needs_step_up",
    message:
      "create secret API keys with POST /admin/ac/api-keys {title, password}",
  })
}

/**
 * Admin invites only with a password step-up (IR-W2-270 M1). An invite
 * returns its token, so a stolen session could create one, accept it as a
 * second admin and have the owner approve that admin's launch or publication
 * request in one step. Medusa's `POST /admin/invites` and
 * `POST /admin/invites/:id/resend` (a fresh token) therefore answer 403
 * `invite_needs_step_up`; use `POST /admin/ac/invites {email, password}` and
 * `POST /admin/ac/invites/:id/resend {password}`. Accepting an invite is a
 * different route and is not affected.
 */
export function refuseCoreInviteIssue(
  _req: MedusaRequest,
  res: MedusaResponse,
  _next: MedusaNextFunction
): void {
  res.status(403).json({
    code: "invite_needs_step_up",
    message:
      "create or resend invites with POST /admin/ac/invites {email, password} or POST /admin/ac/invites/:id/resend {password}",
  })
}

/**
 * No admin-minted password resets (IR-W2-271 H1). Medusa's
 * `POST /admin/users/:id/reset-password` returns a reset token for any user
 * to any signed-in session. With it a stolen session sets a new password
 * and then passes every step-up (keys, invites, the owner's own approval),
 * or takes over another admin. So the route answers 403
 * `reset_needs_step_up` for everyone, fail closed; an admin who forgot the
 * password uses the server's user CLI (docs/security/admin-auth.md).
 */
export function refuseCoreAdminPasswordReset(
  _req: MedusaRequest,
  res: MedusaResponse,
  _next: MedusaNextFunction
): void {
  res.status(403).json({
    code: "reset_needs_step_up",
    message:
      "admin password resets are not issued over the API; use the server's user CLI",
  })
}
