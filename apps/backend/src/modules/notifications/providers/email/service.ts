import { randomBytes } from "node:crypto"
import type {
  Logger,
  ProviderSendNotificationDTO,
  ProviderSendNotificationResultsDTO,
} from "@medusajs/framework/types"
import {
  AbstractNotificationProviderService,
  MedusaError,
} from "@medusajs/framework/utils"
import nodemailer, { type Transporter } from "nodemailer"
import { render } from "../../templates"
import { memoryOutbox, takeInjectedFailure } from "./memory-outbox"
import { listUnsubscribeHeaders } from "./list-unsubscribe"
import type { AcEmailOptions } from "./options"

/**
 * Turns a transport error into a short code. Provider messages are never
 * passed on: an SMTP reply can contain the recipient address. SMTP 5xx
 * replies are permanent (smtp_5xx); everything else is retried.
 */
export function errorCode(e: unknown): string {
  const err = e as { responseCode?: number; code?: string }
  if (typeof err?.responseCode === "number") {
    return err.responseCode >= 500 ? "smtp_5xx" : "smtp_4xx"
  }
  if (typeof err?.code === "string" && /^[A-Z_]{2,40}$/.test(err.code)) {
    return err.code
  }
  return "send_failed"
}

/** Hosts of the staging/local mail catcher (Mailpit), which may skip TLS. */
export const PLAINTEXT_SMTP_HOSTS = new Set([
  "mailpit",
  "localhost",
  "127.0.0.1",
  "::1",
])

/** True when this SMTP configuration may be used (S3-07). */
export function smtpTlsAllowed(
  host: string,
  secure: boolean | undefined,
  requireTLS: boolean | undefined
): boolean {
  return (
    secure === true ||
    requireTLS === true ||
    PLAINTEXT_SMTP_HOSTS.has(host.trim().toLowerCase())
  )
}

/** Error whose message is only `ac-mail:<code>` (read back by the dispatcher). */
export function mailError(code: string): Error {
  return new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `ac-mail:${code}`)
}

/**
 * Medusa Notification Module provider for the `email` channel
 * (docs/architecture/order-notifications.md section 3). It renders the
 * template from the minimal data the dispatcher passes and hands it to a
 * transport: SMTP (Mailpit in dev/staging; a real relay later, after an owner
 * decision), noop (renders, sends nothing) or memory (tests). Swapping the
 * provider means registering another provider for the `email` channel.
 */
class AcEmailNotificationProviderService extends AbstractNotificationProviderService {
  static identifier = "ac-email"

  private readonly options_: AcEmailOptions
  private readonly logger_: Logger
  private readonly transporter_: Transporter | null

  static validateOptions(options: Record<string, unknown>) {
    const t = options?.transport
    if (t !== "smtp" && t !== "noop" && t !== "memory") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "ac-email: transport must be smtp, noop or memory"
      )
    }
    if (t === "smtp") {
      const smtp = (options as Partial<AcEmailOptions>).smtp
      if (!smtp?.host) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "ac-email: SMTP_HOST is required for the smtp transport"
        )
      }
      if (!smtpTlsAllowed(smtp.host, smtp.secure, smtp.requireTLS)) {
        // Security review S3-07: a real relay must use TLS, or a network
        // position that strips STARTTLS reads the password and emails.
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "ac-email: SMTP to a host other than the local catcher needs SMTP_SECURE=true or SMTP_REQUIRE_TLS=true"
        )
      }
    }
    if (t === "memory" && process.env.NODE_ENV !== "test") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "ac-email: the memory transport is for tests only"
      )
    }
  }

  constructor({ logger }: { logger: Logger }, options: AcEmailOptions) {
    super()
    this.logger_ = logger
    this.options_ = options
    this.transporter_ =
      options.transport === "smtp" && options.smtp
        ? nodemailer.createTransport({
            host: options.smtp.host,
            port: options.smtp.port,
            secure: options.smtp.secure,
            requireTLS: options.smtp.requireTLS,
            tls: { minVersion: "TLSv1.2" },
            auth: options.smtp.user
              ? { user: options.smtp.user, pass: options.smtp.password }
              : undefined,
            connectionTimeout: 10_000,
            greetingTimeout: 10_000,
            socketTimeout: 20_000,
            // nodemailer's own logger would print addresses: keep it off.
            logger: false,
            debug: false,
          })
        : null
  }

  async send(
    notification: ProviderSendNotificationDTO
  ): Promise<ProviderSendNotificationResultsDTO> {
    const content = render(notification.template, notification.data ?? {}, {
      envLabel: this.options_.envLabel,
      supportContact: this.options_.supportContact,
    })
    const headers = listUnsubscribeHeaders(
      notification.template,
      notification.data as Record<string, unknown> | null | undefined
    )
    const message = {
      ...(headers ? { headers } : {}),
      from: notification.from || this.options_.from,
      to: notification.to,
      subject: content.subject,
      text: content.text,
      html: content.html,
    }

    if (this.options_.transport === "memory") {
      const injected = takeInjectedFailure()
      if (injected) {
        throw mailError(injected)
      }
      const messageId = `<${randomBytes(8).toString("hex")}@memory.invalid>`
      memoryOutbox.push({
        ...message,
        template: notification.template,
        messageId,
      })
      return { id: messageId }
    }

    if (!this.transporter_) {
      // noop: rendered, not sent. The id says so in the dispatch record.
      this.logger_.info(
        `[ac-email] noop template=${notification.template} (MAIL_TRANSPORT not set to smtp)`
      )
      return { id: `noop:${randomBytes(8).toString("hex")}` }
    }

    try {
      // B137-01: rendered mail never makes nodemailer read a file or fetch a
      // URL (attachments, alternatives or raw given as path/href).
      const info = await this.transporter_.sendMail({
        ...message,
        disableFileAccess: true,
        disableUrlAccess: true,
      })
      if (info.rejected?.length) {
        throw mailError("smtp_5xx")
      }
      return {
        id: typeof info.messageId === "string" ? info.messageId : undefined,
      }
    } catch (e) {
      if ((e as Error)?.message?.startsWith("ac-mail:")) {
        throw e
      }
      throw mailError(errorCode(e))
    }
  }
}

export default AcEmailNotificationProviderService
