import { mailOptionsFromEnv } from "../../modules/notifications/providers/email/options"

/**
 * The live-send switch as the mail provider saw it at boot (AG-013-20).
 * medusa-config.ts builds the notification provider from the environment once,
 * when the process starts; consent rows must be labelled from that same
 * snapshot, not from an environment read at request time that may differ from
 * what the provider can actually deliver. Live means MAIL_TRANSPORT=smtp with
 * an explicit SMTP_HOST (the default 127.0.0.1 is a catcher, not a live path).
 */
function fromEnv(env: NodeJS.ProcessEnv): boolean {
  return (
    mailOptionsFromEnv(env).transport === "smtp" &&
    typeof env.SMTP_HOST === "string" &&
    env.SMTP_HOST.trim() !== ""
  )
}

let bootLive = fromEnv(process.env)

export const bootMailIsLive = (): boolean => bootLive

/** Tests only: stands in for a different boot configuration. */
export function setBootMailIsLiveForTest(
  live: boolean | { env: NodeJS.ProcessEnv }
): void {
  bootLive = typeof live === "boolean" ? live : fromEnv(live.env)
}

/**
 * The one `simulated` predicate for consent rows and consent reads: rows are
 * real only when the boot-time live switch is on. A customer-messages pause is
 * not part of it (signup refuses under a pause before writing). Confirm does
 * not use it: the module copies the request row's own flag.
 */
export const consentSimulated = (): boolean => !bootLive
