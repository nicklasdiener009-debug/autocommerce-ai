import { cookies } from "next/headers"
import type { Locale } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import { CART_COOKIE, isValidCartId } from "@/lib/cookies"
import { retrieveCart } from "@/lib/store"
import { CartLinkView } from "./Shell"

/** Header cart link with the item count read from the backend cart. */
export async function CartLink({
  locale,
  dict,
}: {
  locale: Locale
  dict: Dictionary
}) {
  const cartId = (await cookies()).get(CART_COOKIE)?.value
  let count: number | null = null
  if (isValidCartId(cartId)) {
    try {
      const lookup = await retrieveCart(cartId)
      if (lookup.status === "ok") {
        count = (lookup.cart.items ?? []).reduce(
          (sum, item) => sum + item.quantity,
          0
        )
      }
    } catch {
      count = null
    }
  }
  return <CartLinkView locale={locale} dict={dict} count={count} />
}
