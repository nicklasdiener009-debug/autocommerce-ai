import { cookies } from "next/headers"
import { isValidOrderRef, orderCookieName } from "./cookies"
import { BackendUnavailableError } from "./medusa/client"
import type { OrderSummary } from "./medusa/types"
import { paymentView, type PaymentView } from "./payment-state"
import { getOrderStatus } from "./store"

export type OrderPageData =
  | {
      kind: "status"
      view: PaymentView
      order?: OrderSummary
      ref: string | null
    }
  | { kind: "unavailable" }

/**
 * Status for an order reference, using the token cookie set when checkout
 * started. Without the cookie the backend is not asked and nothing is shown.
 */
export async function loadOrderStatus(ref: unknown): Promise<OrderPageData> {
  if (!isValidOrderRef(ref))
    return { kind: "status", view: "no_access", ref: null }
  const token = (await cookies()).get(orderCookieName(ref))?.value
  if (!token) return { kind: "status", view: "no_access", ref }
  try {
    const status = await getOrderStatus(ref, token)
    const view = paymentView(status)
    return {
      kind: "status",
      view,
      order: view === "paid" ? status?.order : undefined,
      ref,
    }
  } catch (error) {
    if (error instanceof BackendUnavailableError) return { kind: "unavailable" }
    throw error
  }
}
