import { readdirSync, readFileSync, statSync } from "fs"
import { join, relative } from "path"

/**
 * B133-05c: route inventory with an auth class. Every file route under
 * src/api must be classified. /admin routes are all `admin` (Medusa
 * authenticates every /admin route; ac/* adds actor checks). Any other route
 * must be listed below by hand, so adding one fails this test until someone
 * decides how it is protected.
 */
type AuthClass =
  "admin" | "public-probe" | "public-token" | "public-rate-limited"

const NON_ADMIN: Record<string, AuthClass> = {
  "ready/route.ts": "public-probe",
  "ac/unsubscribe/route.ts": "public-token",
  "store/ac/orders/[order_ref]/invoices/route.ts": "public-token",
  "store/ac/orders/[order_ref]/invoices/[invoice_id]/pdf/route.ts":
    "public-token",
  "store/ac/storefront-config/route.ts": "public-probe",
  "store/ac/feed/route.ts": "public-rate-limited",
  // Read-only handle lookup scoped by the publishable key; uniform 404 (B127-07).
  "store/ac/product-redirect/route.ts": "public-probe",
  "store/ac/checkout/[cart_id]/start/route.ts": "public-rate-limited",
  "store/ac/marketing/consent/confirm/route.ts": "public-token",
  "store/ac/marketing/consent/signup/route.ts": "public-rate-limited",
  "store/ac/orders/[order_ref]/status/route.ts": "public-token",
  "store/ac/self-service/cancel-request/route.ts": "public-token",
  "store/ac/self-service/order-lines/route.ts": "public-token",
  "store/ac/self-service/privacy-request/route.ts": "public-token",
  "store/ac/self-service/return-request/route.ts": "public-token",
  "store/ac/support/contact/route.ts": "public-rate-limited",
  // B132-08: HMAC-signed provider webhook, rate limited per IP before the check.
  "hooks/email-events/route.ts": "public-rate-limited",
  // B127-07: public catalogue read (publishable key channel, opted-in rows only).
  "store/ac/product-redirect/route.ts": "public-probe",
}

function routes(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) {
      if (e !== "__tests__") routes(p, out)
    } else if (e === "route.ts") out.push(relative(join(__dirname, ".."), p))
  }
  return out
}

describe("route inventory", () => {
  const all = routes(join(__dirname, "..")).sort()
  const classOf = (r: string): AuthClass | undefined =>
    r.startsWith("admin/") ? "admin" : NON_ADMIN[r]

  it("classifies every route", () => {
    const unclassified = all.filter((r) => !classOf(r))
    expect(unclassified).toEqual([])
  })

  it("lists no route that no longer exists", () => {
    expect(Object.keys(NON_ADMIN).filter((r) => !all.includes(r))).toEqual([])
  })

  it("keeps every admin route under /admin/ac", () => {
    expect(
      all.filter((r) => r.startsWith("admin/") && !r.startsWith("admin/ac/"))
    ).toEqual([])
  })

  it("token routes check a token or `proven` in their source", () => {
    for (const [r, c] of Object.entries(NON_ADMIN)) {
      if (c !== "public-token") continue
      const src = readFileSync(join(__dirname, "..", r), "utf8")
      expect(src).toMatch(/token|link|access|proven\(/i)
    }
  })
})
