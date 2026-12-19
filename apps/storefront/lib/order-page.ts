import { cookies } from "next/headers"
import { isValidOrderRef, orderCookieName } from "./cookies"
import { BackendUnavailableError } from "./medusa/client"
import type {
  OrderActions,
  OrderReturn,
  OrderShipment,
  OrderSummary,
} from "./medusa/types"
import { paymentView, type PaymentView } from "./payment-state"
import { getOrderStatus } from "./store"

export type OrderPageData =
  | {
      kind: "status"
      view: PaymentView
      order?: OrderSummary
      shipments?: OrderShipment[]
      returns?: OrderReturn[]
      actions?: OrderActions
      ref: string | null
    }
  | { kind: "unavailable" }

/**
 * Status for an order reference, using the token cookie set when checkout
 * started or by the signed link of the order e-mails (`link/route.ts`). Without the cookie the backend is not asked and nothing is shown.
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
      shipments: view === "paid" ? (status?.shipments ?? []) : undefined,
      returns: view === "paid" ? (status?.returns ?? []) : undefined,
      actions: view === "paid" ? status?.actions : undefined,
      ref,
    }
  } catch (error) {
    if (error instanceof BackendUnavailableError) return { kind: "unavailable" }
    throw error
  }
}
