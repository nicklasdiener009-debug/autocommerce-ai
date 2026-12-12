import { cookies } from "next/headers"
import { isValidOrderRef, orderCookieName } from "./cookies"
import { BackendUnavailableError } from "./medusa/client"
import type {
  OrderActions,
  OrderShipment,
  OrderState,
  OrderSummary,
  RefundState,
  ReturnState,
} from "./medusa/types"
import { paymentView, type PaymentView } from "./payment-state"
import { getOrderStatus } from "./store"

export type OrderPageData =
  | {
      kind: "status"
      view: PaymentView
      order?: OrderSummary
      shipments?: OrderShipment[]
      actions?: OrderActions
      orderState?: OrderState
      returnState?: ReturnState | null
      refundState?: RefundState | null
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
      actions: view === "paid" ? status?.actions : undefined,
      orderState: view === "paid" ? status?.order_state : undefined,
      returnState: view === "paid" ? status?.return_state : undefined,
      refundState: view === "paid" ? status?.refund_state : undefined,
      ref,
    }
  } catch (error) {
    if (error instanceof BackendUnavailableError) return { kind: "unavailable" }
    throw error
  }
}
