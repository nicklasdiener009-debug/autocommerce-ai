import { cookies } from "next/headers"
import type { Locale } from "@/i18n/config"
import { toCartView, type CartView } from "./cart"
import { toImageSrc } from "./catalogue-image"
import { CART_COOKIE, isValidCartId } from "./cookies"
import { getLocalisedTitles, retrieveCart } from "./store"

export type CartPageData =
  | { kind: "cart"; cart: CartView | null; stale: boolean }
  | { kind: "unavailable" }

/** Cart for the current visitor, with titles in the page's locale. */
export async function loadCart(locale: Locale): Promise<CartPageData> {
  const raw = (await cookies()).get(CART_COOKIE)?.value
  if (raw === undefined) return { kind: "cart", cart: null, stale: false }
  if (!isValidCartId(raw)) return { kind: "cart", cart: null, stale: true }
  const lookup = await retrieveCart(raw, locale)
  if (lookup.status !== "ok") return { kind: "cart", cart: null, stale: true }
  const titles = await getLocalisedTitles(lookup.cart, locale).catch(
    () => undefined
  )
  return {
    kind: "cart",
    cart: toCartView(lookup.cart, titles, (url) => toImageSrc(url)),
    stale: false,
  }
}
