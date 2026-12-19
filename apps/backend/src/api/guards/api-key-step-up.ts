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
