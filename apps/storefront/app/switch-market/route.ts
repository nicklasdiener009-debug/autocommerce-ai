import { cookies } from "next/headers"
import { isLocale, switchLocalePath } from "@/i18n/config"
import {
  CART_COOKIE,
  LOCALE_COOKIE,
  isValidCartId,
  localeCookieOptions,
} from "@/lib/cookies"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { isSameOriginPost } from "@/lib/same-origin"
import { retrieveCart, setCartRegion } from "@/lib/store"

/**
 * Market chooser and language switcher (contract section 8). A plain form
 * POST answered with 303, so the browser does a full page load in the new
 * language: `<html lang>` changes and no page of the old locale stays in the
 * DOM. Keeps the path (e.g. the product handle) and in-page anchor, and moves
 * the cart's region.
 */
export async function POST(request: Request) {
  // Same-origin form posts only (the cart cookie is SameSite=Lax as well).
  if (!isSameOriginPost(request.headers, request.url)) {
    return new Response(null, { status: 403 })
  }
  const form = await request.formData()
  const to = form.get("to")
  if (!isLocale(to)) return redirect("/")
  const path = form.get("path")
  const target =
    (typeof path === "string" && switchLocalePath(path, to)) || `/${to}`

  const store = await cookies()
  store.set(LOCALE_COOKIE, to, localeCookieOptions())
  const cartId = store.get(CART_COOKIE)?.value
  if (isValidCartId(cartId)) {
    try {
      const lookup = await retrieveCart(cartId)
      if (lookup.status === "ok") await setCartRegion(cartId, to)
    } catch (error) {
      if (!(error instanceof BackendUnavailableError)) throw error
    }
  }
  return redirect(target)
}

function redirect(location: string) {
  // Relative Location: correct behind a proxy, and only local paths get here.
  return new Response(null, { status: 303, headers: { Location: location } })
}
