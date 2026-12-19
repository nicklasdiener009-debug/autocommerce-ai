/**
 * Email provider options (docs/architecture/order-notifications.md section 3).
 * Read from the environment by medusa-config.ts; SMTP_PASSWORD is referenced
 * by name only and never logged.
 */
import { sellerFromEnv } from "../../../../lib/invoicing/seller"
import type { MailSeller } from "../../templates/legal-footer"

export type MailTransportKind = "smtp" | "noop" | "memory"

export type AcEmailOptions = {
  transport: MailTransportKind
  from: string
  envLabel: string
  supportContact: string
  /** LEGAL_SELLER_* identity for the customer mail footer (B179-08). */
  seller?: MailSeller
  smtp?: {
    host: string
    port: number
    secure: boolean
    requireTLS: boolean
    user?: string
    password?: string
  }
}

export const DEFAULT_FROM = "AutoCommerce TEST <no-reply@example.invalid>"
export const DEFAULT_SUPPORT = "[support contact placeholder]"

export function mailOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env
): AcEmailOptions {
  const raw = (env.MAIL_TRANSPORT || "noop").toLowerCase()
  const transport: MailTransportKind =
    raw === "smtp" || raw === "memory" ? raw : "noop"
  const opts: AcEmailOptions = {
    transport,
    from: env.MAIL_FROM || DEFAULT_FROM,
    envLabel: env.MAIL_ENV_LABEL || "TEST",
    supportContact: env.MAIL_SUPPORT_CONTACT || DEFAULT_SUPPORT,
    seller: sellerFromEnv(env),
  }
  if (transport === "smtp") {
    opts.smtp = {
      host: env.SMTP_HOST || "127.0.0.1",
      port: Number(env.SMTP_PORT || 1025),
      secure: env.SMTP_SECURE === "true",
      requireTLS: env.SMTP_REQUIRE_TLS === "true",
      user: env.SMTP_USER || undefined,
      password: env.SMTP_PASSWORD || undefined,
    }
  }
  return opts
}
