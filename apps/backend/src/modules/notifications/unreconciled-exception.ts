import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import { EXCEPTION_PORT_KEY } from "../../lib/ops/exception-port"
import { resolveExceptionPort } from "../../workflows/supplier-orders/steps"
import { STORE_LAUNCH_MODULE } from "../store-launch/setup"
import { ORDER_ACCESS_MODULE } from "../order-access"

type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }

export const UNRECONCILED_REASON = "payment_unreconciled"

/**
 * What the webhook pre-check knows about a paid session Medusa no longer
 * has (B171-01): Medusa hard-deletes replaced payment sessions, so the cart
 * comes from the order access record named by the event's order_ref.
 */
export type GoneSessionHint = {
  cart_id: string
  amount_cents?: number | null
}

/**
 * The cart a deleted payment session belonged to, from the binding stored
 * at checkout start (order_access.bound_session_id). Null when unknown.
 */
export async function cartForGoneSession(
  container: MedusaContainer,
  paymentSessionId: string
): Promise<string | null> {
  let orderAccess: {
    listOrderAccesses(f: Record<string, unknown>): Promise<any[]>
  } | null
  try {
    orderAccess = container.resolve(ORDER_ACCESS_MODULE, {
      allowUnregistered: true,
    }) as typeof orderAccess
  } catch {
    return null
  }
  if (!orderAccess) return null
  const [record] = await orderAccess.listOrderAccesses({
    bound_session_id: paymentSessionId,
  })
  if (typeof record?.cart_id === "string") return record.cart_id
  return cartFromOpenException(container, paymentSessionId)
}

/**
 * IR-W2-231 M1: after a restart (double submit) the binding names the NEW
 * session, so a paid replaced one is found through the cart recorded on its
 * payment_uncertain exception (opened from the webhook's cart hint).
 */
async function cartFromOpenException(
  container: MedusaContainer,
  paymentSessionId: string
): Promise<string | null> {
  try {
    const svc = container.resolve(EXCEPTION_PORT_KEY, {
      allowUnregistered: true,
    }) as {
      listOpsExceptions?(f: Record<string, unknown>): Promise<any[]>
    } | null
    if (typeof svc?.listOpsExceptions !== "function") return null
    const rows = await svc.listOpsExceptions({
      dedupe_key: `${UNRECONCILED_REASON}:${paymentSessionId}`,
    })
    for (const r of rows) {
      const cart = r?.evidence?.cart_id
      if (typeof cart === "string" && cart) return cart
    }
    return null
  } catch {
    return null
  }
}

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
  source: string,
  hint?: GoneSessionHint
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
      // B171-01: a paid session that was deleted (replaced) still needs it.
      withDeleted: true,
    })
    const ps = sessions[0]
    let cartId: string | undefined
    if (ps) {
      const { data: links } = await query.graph({
        entity: "cart_payment_collection",
        fields: ["cart_id"],
        filters: { payment_collection_id: ps.payment_collection_id },
      })
      cartId = links[0]?.cart_id as string | undefined
    } else {
      // B171-01: the session row is gone (replaced after Stripe took the
      // payment). The cart still identifies the store and the customer.
      cartId =
        hint?.cart_id ??
        (await cartForGoneSession(container, paymentSessionId)) ??
        undefined
      if (!cartId) return fail("session_not_found")
    }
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
        amount:
          ps?.amount != null
            ? String(ps.amount)
            : hint?.amount_cents != null
              ? (hint.amount_cents / 100).toFixed(2)
              : null,
        currency_code: ps ? (ps.currency_code ?? null) : null,
        session_gone: !ps,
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
