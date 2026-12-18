import { isLocale } from "@/i18n/config"
import {
  ORDER_INDEX_COOKIE,
  isValidOrderRef,
  orderCookieName,
  orderCookieOptions,
  rememberOrderRef,
} from "@/lib/cookies"
import { orderPath, readLinkToken } from "@/lib/order-link"

function cookieValue(header: string | null, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=")
    if (i > 0 && part.slice(0, i).trim() === name)
      return part.slice(i + 1).trim()
  }
  return null
}

/**
 * Entry of the signed order link in the order e-mails (AG-016-05). A plain
 * GET that only stores the token in this browser's order cookie and answers
 * 303 to the clean order page, so the token leaves the URL. It reads and
 * changes nothing at the backend, so a mail scanner opening the link does no
 * harm. A malformed token sets no cookie; a wrong one is refused by the
 * backend on the order page (the same "no access" page as no token).
 * Never cached, never sent on as a referrer, never logged by the app.
 */
export async function GET(
  request: Request,
  ctx: { params: Promise<{ locale: string; ref: string }> }
) {
  const { locale, ref } = await ctx.params
  if (!isLocale(locale) || !isValidOrderRef(ref)) {
    return new Response(null, { status: 404 })
  }
  const token = readLinkToken(new URL(request.url).searchParams.get("k"))
  const headers = new Headers({
    Location: orderPath(locale, ref),
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  })
  // Keep a checkout token already in this browser (it does not expire); a
  // missing cookie or an earlier link token is replaced.
  const existing = cookieValue(
    request.headers.get("cookie"),
    orderCookieName(ref)
  )
  if (token && !(existing && !existing.startsWith("l1."))) {
    const o = orderCookieOptions()
    const set = (name: string, value: string, maxAge: number) =>
      headers.append(
        "Set-Cookie",
        [
          `${name}=${value}`,
          `Max-Age=${maxAge}`,
          `Path=${o.path}`,
          "HttpOnly",
          `SameSite=Lax`,
          ...(o.secure ? ["Secure"] : []),
        ].join("; ")
      )
    set(orderCookieName(ref), token, o.maxAge)
    // Keep the order index in step so the eviction limit still holds.
    const { index, evict } = rememberOrderRef(
      cookieValue(request.headers.get("cookie"), ORDER_INDEX_COOKIE) ??
        undefined,
      ref
    )
    for (const old of evict) set(orderCookieName(old), "", 0)
    set(ORDER_INDEX_COOKIE, index, o.maxAge)
  }
  return new Response(null, { status: 303, headers })
}
