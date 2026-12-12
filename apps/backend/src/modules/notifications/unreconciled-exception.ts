import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import { resolveExceptionPort } from "../../workflows/supplier-orders/steps"
import { STORE_LAUNCH_MODULE } from "../store-launch/setup"

type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }

export const UNRECONCILED_REASON = "payment_unreconciled"

/**
 * Opens the operational exception for a captured payment without an order
 * (AG-015-12b), next to the operator notification, so it shows in the
 * control centre. One per Medusa payment session (dedupe key). The store is
 * the cart's store profile, else its sales channel. Evidence holds ids only,
 * no personal data. Never throws: a failure is logged with the session id.
 */
export async function openUnreconciledException(
  container: MedusaContainer,
  paymentSessionId: string,
  source: string
): Promise<{ id: string; created: boolean } | null> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const fail = (code: string) => {
    logger.warn(
      formatLog("notifications", "unreconciled_exception.failed", {
        payment_session_id: paymentSessionId,
        code,
      })
    )
    return null
  }
  const port = resolveExceptionPort(container as any)
  if (!port) return fail("no_port")
  try {
    const query = container.resolve(
      ContainerRegistrationKeys.QUERY
    ) as unknown as Query
    const { data: sessions } = await query.graph({
      entity: "payment_session",
      fields: ["id", "payment_collection_id", "amount", "currency_code"],
      filters: { id: paymentSessionId },
    })
    const ps = sessions[0]
    if (!ps) return fail("session_not_found")
    const { data: links } = await query.graph({
      entity: "cart_payment_collection",
      fields: ["cart_id"],
      filters: { payment_collection_id: ps.payment_collection_id },
    })
    const cartId = links[0]?.cart_id as string | undefined
    let channel: string | null = null
    if (cartId) {
      const { data: carts } = await query.graph({
        entity: "cart",
        fields: ["id", "sales_channel_id"],
        filters: { id: cartId },
      })
      channel = carts[0]?.sales_channel_id ?? null
    }
    let storeId = channel
    if (channel) {
      const stores = container.resolve(STORE_LAUNCH_MODULE) as {
        findStoreByChannel(id: string): Promise<{ id: string } | null>
      }
      storeId = (await stores.findStoreByChannel(channel))?.id ?? channel
    }
    if (!storeId) return fail("store_unknown")
    return await port.open({
      kind: "payment_uncertain",
      severity: "high",
      store_id: storeId,
      order_id: null,
      subject_type: "payment_session",
      subject_id: paymentSessionId,
      dedupe_key: `${UNRECONCILED_REASON}:${paymentSessionId}`,
      reason_code: UNRECONCILED_REASON,
      evidence: {
        payment_session_id: paymentSessionId,
        cart_id: cartId ?? null,
        amount: ps.amount != null ? String(ps.amount) : null,
        currency_code: ps.currency_code ?? null,
        source,
      },
      responsible_role: "operations",
      recommended_action: "complete_order_or_refund",
      retry_eligible: false,
      approval_required: false,
    })
  } catch (e) {
    return fail((e as { code?: string })?.code ?? "open_failed")
  }
}
