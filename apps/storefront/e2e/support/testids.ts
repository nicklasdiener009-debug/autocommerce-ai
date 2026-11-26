// The data-testid names the suite relies on. Proposed by AG-002-03 to the
// storefront workstream (AG-002-02) through the CEO thread; one list so a
// rename is a one-line change. Form inputs are found by their `name`
// attribute (contract section 5 field names), not by test id.
export const T = {
  demoBanner: "demo-banner",
  marketLink: (l: string) => `market-link-${l}`,
  localeSwitch: (l: string) => `locale-switch-${l}`,
  productCard: "product-card",
  productTitle: "product-title",
  productPrice: "product-price",
  addToCart: "add-to-cart",
  productUnavailable: "product-unavailable",
  cartLink: "cart-link",
  cartCount: "cart-count",
  cartLine: "cart-line",
  cartLineQuantity: "cart-line-quantity",
  cartLineRemove: "cart-line-remove",
  cartTotal: "cart-total",
  cartEmpty: "cart-empty",
  checkoutButton: "checkout-button",
  shippingOption: "shipping-option",
  checkoutSubmit: "checkout-submit",
  checkoutError: "checkout-error",
  // Return / order page: one element whose data-state attribute is the
  // backend state (pending | paid | failed | expired | canceled).
  orderState: "order-state",
  orderDisplayId: "order-display-id",
  orderLine: "order-line",
  orderTotal: "order-total",
  checkoutCancelled: "checkout-cancelled",
  backToCart: "back-to-cart",
} as const

/** Checkout form field names (contract section 5). */
export const FIELDS = [
  "email",
  "first_name",
  "last_name",
  "address_1",
  "postal_code",
  "city",
] as const
