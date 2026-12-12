import type { MedusaRequest } from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import { resolveGovernance } from "../../../../lib/ops/governance-port"
import { pauseCheck } from "../../../../lib/ops/pause-guard"
import type { ReplySendDeps } from "../../../../lib/support/reply-send"
import { emailHash } from "../../../../lib/support-intake/email"
import { mailOptionsFromEnv } from "../../../../modules/notifications/providers/email/options"
import { PRIVACY_REQUEST_MODULE } from "../../../../modules/privacy-request"
import type PrivacyRequestModuleService from "../../../../modules/privacy-request/service"
import { support } from "./shared"

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}
type Notifications = {
  createNotifications(d: Record<string, unknown>): Promise<unknown>
}

/**
 * Wiring of the staff reply send (AG-010-36) in the app container: support
 * and privacy modules, the order's e-mail through Query, the bound
 * governance port and pause check, and Medusa's notification module (the
 * `ac-email` provider). Live only when MAIL_TRANSPORT=smtp.
 */
export function replySendDeps(req: MedusaRequest): ReplySendDeps {
  const privacy = req.scope.resolve<PrivacyRequestModuleService>(
    PRIVACY_REQUEST_MODULE
  )
  const query = req.scope.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  return {
    support: support(req) as unknown as ReplySendDeps["support"],
    contactForCase: (store_id, case_id) =>
      privacy.contactForCase(store_id, case_id),
    async orderEmail(order_id) {
      const { data } = await query.graph({
        entity: "order",
        fields: ["id", "sales_channel_id", "email"],
        filters: { id: order_id },
      })
      if (!data[0]) return null
      return {
        sales_channel_id: data[0].sales_channel_id ?? null,
        email: typeof data[0].email === "string" ? data[0].email : null,
      }
    },
    hashEmail: (email) => emailHash(email),
    isPaused: pauseCheck(req.scope),
    governance: resolveGovernance(req.scope),
    mail: {
      effectMode: () =>
        mailOptionsFromEnv(process.env).transport === "smtp"
          ? "live"
          : "simulation",
      async send(input) {
        const created = (await req.scope
          .resolve<Notifications>(Modules.NOTIFICATION)
          .createNotifications({
            to: input.to,
            channel: "email",
            template: input.template,
            data: input.data,
            idempotency_key: input.idempotency_key,
          })) as { status?: string } | undefined
        if (created?.status !== "success")
          throw new MedusaError(
            MedusaError.Types.UNEXPECTED_STATE,
            "ac-mail:not_confirmed"
          )
      },
    },
  }
}
