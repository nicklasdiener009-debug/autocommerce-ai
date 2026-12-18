import { NextResponse, type NextRequest } from "next/server"
import { isLocale } from "@/i18n/config"
import { productGate } from "@/lib/product-gate"
import { maintenanceResponse } from "@/lib/maintenance"

/**
 * MAINTENANCE_MODE=1 answers a static 503 (B133-07a). Unknown or unpublished
 * products answer 404 (rewritten to the not-found page).
 */
export async function proxy(request: NextRequest) {
  const down = maintenanceResponse(
    request.nextUrl.pathname,
    request.headers.get("x-forwarded-for"),
    process.env
  )
  if (down) return down as NextResponse
  const [, locale, section, handle, extra] = request.nextUrl.pathname.split("/")
  if (
    !isLocale(locale) ||
    section !== "products" ||
    !handle ||
    extra !== undefined
  )
    return NextResponse.next()
  if ((await productGate(locale, handle)) === "ok") return NextResponse.next()
  const url = request.nextUrl.clone()
  url.pathname = `/${locale}/products/${handle}/not-found`
  return NextResponse.rewrite(url, { status: 404 })
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|health|healthz|api/health).*)",
  ],
}
