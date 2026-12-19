import { NextResponse, type NextRequest } from "next/server"
import { isLocale } from "@/i18n/config"
import { productGate } from "@/lib/product-gate"

/** Unknown or unpublished products answer 404 (rewritten to the not-found page). */
export async function proxy(request: NextRequest) {
  const [, locale, section, handle] = request.nextUrl.pathname.split("/")
  // Only /<locale>/products/<handle>: guards against a widened matcher (IR-179 H1).
  if (!isLocale(locale) || section !== "products" || !handle) return NextResponse.next()
  if ((await productGate(locale, handle)) === "ok") return NextResponse.next()
  const url = request.nextUrl.clone()
  url.pathname = `/${locale}/products/${handle}/not-found`
  return NextResponse.rewrite(url, { status: 404 })
}

export const config = { matcher: ["/(nl|de)/products/:handle"] }
