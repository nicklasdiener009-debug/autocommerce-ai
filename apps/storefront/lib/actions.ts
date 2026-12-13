"use server"
// Server actions: the only place cookies are written (httpOnly, server-side).
import { refresh } from "next/cache"
import { cookies } from "next/headers"
import { redirect } from "next/navigation"
import { isLocale, marketCountry, type Locale } from "@/i18n/config"
import { parseQuantity } from "./cart"
import { isUnchangedOverLimitQuantity } from "./cart-quantity"
import { readId } from "./ids"
import {
  SHOWN_TOTAL_FIELD,
  emptyCheckoutState,
  isStripeCheckoutUrl,
  mapBackendError,
  parseCheckoutForm,
  type CheckoutFormState,
} from "./checkout-form"
import {
  CART_COOKIE,
  cartCookieOptions,
  isValidCartId,
  isValidOrderRef,
  ORDER_INDEX_COOKIE,
  orderCookieName,
  rememberOrderRef,
  orderCookieOptions,
} from "./cookies"
import { BackendUnavailableError } from "./medusa/client"
import { confirmNewsletter, readConfirmParams } from "./newsletter-confirm"
import { loadOrderStatus } from "./order-page"
import {
  readKind,
  readRequestForm,
  submitOrderRequest,
  type RequestState,
} from "./order-request"
import { shownCents } from "./money"
import { pickShippingOption } from "./shipping"
import {
  addLineItem,
  addShippingMethod,
  createCart,
  deleteLineItem,
  listShippingOptions,
  retrieveCart,
  startCheckout,
  updateCartDetails,
  updateLineItem,
} from "./store"

function readLocale(formData: FormData): Locale {
  const value = formData.get("locale")
  return isLocale(value) ? value : "nl"
}

async function currentCartId(): Promise<string | undefined> {
  const value = (await cookies()).get(CART_COOKIE)?.value
  return isValidCartId(value) ? value : undefined
}

export type AddToCartState = {
  status:
    "idle" | "added" | "error" | "limit" | "unavailable" | "payment_pending"
}

/**
 * B133-09: the backend refuses a cart edit with 409 payment_pending while the
 * cart's payment is being confirmed (B114-08, B126-05). The cart is kept.
 */
const PAYMENT_PENDING = "payment_pending" as const
function isPaymentPending(res: { status?: number; code?: string | null }) {
  return res.status === 409 && res.code === PAYMENT_PENDING
}

export async function addToCartAction(
  _prev: AddToCartState,
  formData: FormData
): Promise<AddToCartState> {
  const locale = readLocale(formData)
  const variantId = readId(formData, "variant_id")
  const quantity = parseQuantity(formData.get("quantity") ?? "1")
  if (!variantId || !quantity) {
    return { status: "error" }
  }
  try {
    const store = await cookies()
    const lookup = await retrieveCart(await currentCartId())
    let cartId = lookup.status === "ok" ? lookup.cart.id : null
    if (!cartId) {
      const cart = await createCart(locale)
      if (!cart) return { status: "error" }
      cartId = cart.id
      store.set(CART_COOKIE, cartId, cartCookieOptions())
    }
    const res = await addLineItem(cartId, variantId, quantity)
    if (!res.ok) {
      if (res.status === 400 && res.code === "invalid_quantity")
        return { status: "limit" }
      if (res.status === 409 && res.code === "product_not_available")
        return { status: "unavailable" }
      if (isPaymentPending(res)) return { status: PAYMENT_PENDING }
      return { status: "error" }
    }
  } catch (error) {
    if (error instanceof BackendUnavailableError) return { status: "error" }
    throw error
  }
  refresh()
  return { status: "added" }
}

export async function updateLineAction(formData: FormData): Promise<void> {
  const locale = readLocale(formData)
  const lineId = readId(formData, "line_id")
  const requested = formData.get("quantity")
  const quantity = parseQuantity(requested)
  const cartId = await currentCartId()
  let ok = false
  let pending = false
  if (cartId && lineId && quantity) {
    try {
      const res = await updateLineItem(cartId, lineId, quantity)
      ok = res.ok
      pending = !ok && isPaymentPending(res)
    } catch (error) {
      if (!(error instanceof BackendUnavailableError)) throw error
    }
  } else if (cartId && lineId && typeof requested === "string") {
    try {
      const lookup = await retrieveCart(cartId)
      const current =
        lookup.status === "ok"
          ? (lookup.cart.items ?? []).find((item) => item.id === lineId)
              ?.quantity
          : undefined
      ok =
        typeof current === "number" &&
        isUnchangedOverLimitQuantity(requested, current)
    } catch (error) {
      if (!(error instanceof BackendUnavailableError)) throw error
    }
  }
  if (pending) redirect(`/${locale}/cart?error=${PAYMENT_PENDING}`)
  if (!ok) redirect(`/${locale}/cart?error=update`)
  refresh()
}

export async function removeLineAction(formData: FormData): Promise<void> {
  const locale = readLocale(formData)
  const lineId = readId(formData, "line_id")
  const cartId = await currentCartId()
  let ok = false
  let pending = false
  if (cartId && lineId) {
    try {
      const res = await deleteLineItem(cartId, lineId)
      ok = res.ok
      pending = !ok && isPaymentPending(res)
    } catch (error) {
      if (!(error instanceof BackendUnavailableError)) throw error
    }
  }
  if (pending) redirect(`/${locale}/cart?error=${PAYMENT_PENDING}`)
  if (!ok) redirect(`/${locale}/cart?error=update`)
  refresh()
}

/** Drop the cart cookie once its cart became an order or vanished. */
export async function forgetStaleCartAction(): Promise<void> {
  const store = await cookies()
  const cartId = await currentCartId()
  if (!cartId) {
    if (store.has(CART_COOKIE)) store.delete(CART_COOKIE)
    return
  }
  try {
    const lookup = await retrieveCart(cartId)
    if (lookup.status === "ok") return
  } catch (error) {
    if (error instanceof BackendUnavailableError) return
    throw error
  }
  store.delete(CART_COOKIE)
}

export async function startCheckoutAction(
  _prev: CheckoutFormState,
  formData: FormData
): Promise<CheckoutFormState> {
  const locale = readLocale(formData)
  const { values, fieldErrors } = parseCheckoutForm(formData, locale)
  if (Object.keys(fieldErrors).length > 0) {
    return { values, fieldErrors, formError: null }
  }
  const fail = (code: string | null): CheckoutFormState => {
    // Show the new total, so the next submit confirms it.
    if (code === "price_changed") refresh()
    const mapped = mapBackendError(code)
    return {
      values,
      fieldErrors: mapped.field ? { [mapped.field]: "invalid_email" } : {},
      formError: mapped.formError,
    }
  }

  let checkoutUrl: string
  let cartId: string
  try {
    const lookup = await retrieveCart(await currentCartId())
    if (lookup.status !== "ok") return fail("invalid_cart")
    cartId = lookup.cart.id
    if ((lookup.cart.items ?? []).length === 0) return fail("invalid_cart")

    const address = {
      first_name: values.first_name,
      last_name: values.last_name,
      address_1: values.address_1,
      address_2: values.address_2,
      postal_code: values.postal_code,
      city: values.city,
      country_code: marketCountry[locale],
    }
    const details = await updateCartDetails(cartId, {
      email: values.email,
      shipping_address: address,
      billing_address: address,
    })
    if (!details.ok) return fail(details.code ?? "invalid_address")

    const options = await listShippingOptions(cartId)
    const option = pickShippingOption(options)
    if (!option) return fail("no_shipping_method")
    const method = await addShippingMethod(cartId, option.id)
    if (!method.ok)
      return fail(
        isPaymentPending(method) ? PAYMENT_PENDING : "no_shipping_method"
      )

    // Storing the address or shipping can change the total. The customer must
    // have seen the current one; the form value is used for nothing else.
    const updated = method.data?.cart
    const total = shownCents(updated?.total, updated?.currency_code)
    if (total === null) return fail(null)
    if (formData.get(SHOWN_TOTAL_FIELD) !== String(total)) {
      return fail("price_changed")
    }

    const started = await startCheckout(cartId)
    if (!started.ok || !started.data) return fail(started.code)
    if (
      !isStripeCheckoutUrl(started.data.checkout_url) ||
      !isValidOrderRef(started.data.order_ref) ||
      !started.data.access_token
    ) {
      return fail(null)
    }
    checkoutUrl = started.data.checkout_url
    const store = await cookies()
    store.set(
      orderCookieName(started.data.order_ref),
      started.data.access_token,
      orderCookieOptions()
    )
    // Keep at most MAX_ORDER_COOKIES order tokens; drop the oldest.
    const { index, evict } = rememberOrderRef(
      store.get(ORDER_INDEX_COOKIE)?.value,
      started.data.order_ref
    )
    for (const ref of evict) store.delete(orderCookieName(ref))
    store.set(ORDER_INDEX_COOKIE, index, orderCookieOptions())
  } catch (error) {
    if (error instanceof BackendUnavailableError) {
      return { ...emptyCheckoutState, values, formError: "backend_unavailable" }
    }
    throw error
  }
  redirect(checkoutUrl)
}

/**
 * Newsletter double opt-in: the person presses the button on the confirm page
 * (a mail scanner opening the link must not confirm). The result goes back in
 * the URL as a state only; the token is not carried along.
 */
export async function confirmNewsletterAction(
  formData: FormData
): Promise<void> {
  const locale = readLocale(formData)
  const params = readConfirmParams({
    store: formData.get("store")?.toString(),
    subject: formData.get("subject")?.toString(),
    token: formData.get("token")?.toString(),
  })
  const state = params ? await confirmNewsletter(params) : "invalid"
  redirect(`/${locale}/newsletter/confirm?state=${state}`)
}

/**
 * Cancel or return request from the order page (AG-016-05). Needs the order
 * cookie of this browser; the display id comes from the backend status, never
 * from the form. The result goes back in the URL as a state only: neither the
 * address nor the token is carried along.
 */
export async function requestOrderChangeAction(
  formData: FormData
): Promise<void> {
  const form = readRequestForm(formData)
  if (!form) {
    const ref = formData.get("ref")
    const locale = formData.get("locale")
    const kind = readKind(formData.get("kind"))
    if (isValidOrderRef(ref) && isLocale(locale) && kind) {
      redirect(`/${locale}/order/${ref}/request/${kind}?state=invalid`)
    }
    redirect("/")
  }
  const to = (state: RequestState) =>
    `/${form.locale}/order/${form.ref}/request/${form.kind}?state=${state}`
  const token = (await cookies()).get(orderCookieName(form.ref))?.value
  if (!token) redirect(to("not_found"))
  const page = await loadOrderStatus(form.ref)
  if (page.kind === "unavailable") redirect(to("unavailable"))
  const allowed =
    page.kind === "status" && page.view === "paid" && page.order
      ? form.kind === "cancel"
        ? page.actions?.can_cancel
        : page.actions?.can_return
      : false
  if (!allowed || page.kind !== "status" || !page.order) {
    redirect(
      to(form.kind === "cancel" ? "not_cancellable" : "return_not_possible")
    )
  }
  const state = await submitOrderRequest({
    ...form,
    token,
    displayId: page.order.display_id,
  })
  redirect(to(state))
}
