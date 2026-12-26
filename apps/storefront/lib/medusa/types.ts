// The subset of Medusa v2 (2.23.0) Store API shapes the storefront reads.
// Amounts are major units as returned by the Store API.

export interface StoreRegion {
  id: string
  name: string
  currency_code: string
  countries?: { iso_2: string }[]
}

export interface StoreCalculatedPrice {
  calculated_amount: number | null
  calculated_amount_with_tax?: number | null
  currency_code: string | null
}

export interface StoreVariant {
  id: string
  title: string | null
  sku: string | null
  manage_inventory?: boolean | null
  allow_backorder?: boolean | null
  inventory_quantity?: number | null
  options?: { id: string; value: string; option_id?: string | null }[] | null
  calculated_price?: StoreCalculatedPrice | null
}

export interface StoreProduct {
  id: string
  handle: string
  title: string | null
  subtitle?: string | null
  description: string | null
  thumbnail: string | null
  images?: { id: string; url: string }[] | null
  options?:
    | { id: string; title: string; values?: { id: string; value: string }[] }[]
    | null
  variants?: StoreVariant[] | null
  /** Only metadata.ac_safety is read (B162-04b); never render the rest. */
  metadata?: Record<string, unknown> | null
}

export interface StoreLineItem {
  id: string
  title: string
  product_title?: string | null
  product_handle?: string | null
  variant_title?: string | null
  variant_id?: string | null
  product_id?: string | null
  thumbnail?: string | null
  quantity: number
  unit_price: number
  subtotal?: number | null
  total?: number | null
}

export interface StoreAddress {
  first_name?: string | null
  last_name?: string | null
  address_1?: string | null
  address_2?: string | null
  postal_code?: string | null
  city?: string | null
  country_code?: string | null
}

export interface StoreCart {
  id: string
  region_id?: string | null
  currency_code: string
  email?: string | null
  completed_at?: string | null
  items?: StoreLineItem[] | null
  shipping_address?: StoreAddress | null
  shipping_methods?:
    | {
        id: string
        name: string
        amount: number
        shipping_option_id?: string
      }[]
    | null
  item_subtotal?: number | null
  subtotal?: number | null
  shipping_total?: number | null
  tax_total?: number | null
  total?: number | null
}

export interface StoreShippingOption {
  id: string
  name: string
  amount?: number | null
}

/** Custom checkout routes (contract sections 5 and 7). */
export type CheckoutErrorCode =
  | "invalid_cart"
  | "cart_completed"
  | "missing_field"
  | "invalid_email"
  | "invalid_address"
  | "unsupported_country"
  | "item_unavailable"
  | "no_shipping_method"
  | "payment_pending"
  | "price_changed"
  | "below_store_price"
  | "rate_limited"
  | "store_not_active"
  | "store_misconfigured"
  | "product_not_available"

export interface CheckoutStartResponse {
  checkout_url: string
  /** Opaque reference used in URLs and the order cookie name. */
  order_ref: string
  access_token: string
}

export type PaymentState =
  | "pending"
  | "paid"
  | "failed"
  | "expired"
  | "canceled"
  /** Payment captured, but no order could be created in time: manual follow-up. */
  | "needs_attention"

export interface OrderSummary {
  display_id: number | string
  created_at: string
  items: {
    title: string
    variant_title?: string | null
    quantity: number
    unit_price: number
    total: number
  }[]
  subtotal: number
  shipping_total: number
  tax_total: number
  total: number
  currency_code: string
  shipping_address: {
    first_name?: string | null
    last_name?: string | null
    city?: string | null
    country_code?: string | null
  }
  email: string
}

export interface OrderShipment {
  carrier: string | null
  tracking_number: string | null
  /** https only (the backend drops anything else). */
  tracking_url: string | null
  status: string
  estimated_delivery: string | null
  delivered_at: string | null
}

export type OrderReturnStep =
  | "in_review"
  | "approved"
  | "on_the_way"
  | "received"
  | "completed"
  | "rejected"
  | "cancelled"

/** Where a return stands, as the backend presents it (no internal ids). */
export interface OrderReturn {
  step: OrderReturnStep
  requested_at: string | null
  received_at: string | null
  closed_at: string | null
  /** Money state only: never an amount or a date. Optional for older backends. */
  refund?: "none" | "processing" | "refunded"
}

/** Which requests the order page may offer; the backend still decides each. */
export interface OrderActions {
  can_cancel: boolean
  can_return: boolean
  cancellation_requested: boolean
}

export interface CheckoutStatusResponse {
  state: PaymentState
  order?: OrderSummary
  shipments?: OrderShipment[]
  returns?: OrderReturn[]
  actions?: OrderActions
}
