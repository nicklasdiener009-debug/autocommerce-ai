// Fixes from the PROMPT-002 security review (S-01..S-04, B-01, B-06).
import { describe, expect, it } from "vitest"
import nextConfig, { HSTS, securityHeaders } from "@/next.config"
import { readId } from "@/lib/ids"
import { MAX_ORDER_COOKIES, rememberOrderRef } from "@/lib/cookies"
import { isSameOriginPost } from "@/lib/same-origin"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { statusResult } from "@/lib/store"
import { mapBackendError } from "@/lib/checkout-form"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"

describe("S-01 security headers", () => {
  it("applies frame, sniffing and referrer protection to every path", async () => {
    const rules = await nextConfig.headers!()
    expect(rules).toEqual([{ source: "/:path*", headers: securityHeaders }])
    const byKey = Object.fromEntries(
      securityHeaders.map((h) => [h.key, h.value])
    )
    expect(byKey["X-Frame-Options"]).toBe("DENY")
    expect(byKey["Content-Security-Policy"]).toContain("frame-ancestors 'none'")
    expect(byKey["Content-Security-Policy"]).toContain(
      "form-action 'self' https://checkout.stripe.com"
    )
    expect(byKey["X-Content-Type-Options"]).toBe("nosniff")
    expect(byKey["Referrer-Policy"]).toBe("strict-origin-when-cross-origin")
  })

  it("adds a report-only CSP, a Permissions-Policy and (production) HSTS", () => {
    const byKey = Object.fromEntries(
      securityHeaders.map((h) => [h.key, h.value])
    )
    const ro = byKey["Content-Security-Policy-Report-Only"]
    for (const d of [
      "default-src 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
    ])
      expect(ro).toContain(d)
    expect(ro).not.toMatch(/script-src[^;]*\*/)
    expect(byKey["Permissions-Policy"]).toContain("camera=()")
    expect(HSTS).toMatch(/^max-age=31536000; includeSubDomains$/)
    // Under test NODE_ENV is "test": HSTS must be absent outside production.
    expect(byKey["Strict-Transport-Security"]).toBeUndefined()
  })
})

describe("S-02 IDs from forms", () => {
  const form = (value: string) => new Map([["line_id", value]])
  it("accepts Medusa IDs and refuses path tricks", () => {
    expect(readId(form("cali_01JABC"), "line_id")).toBe("cali_01JABC")
    for (const bad of ["..", ".", "a/b", "a%2Fb", "", "x".repeat(65), "a b"]) {
      expect(readId(form(bad), "line_id"), bad).toBeNull()
    }
    expect(readId(new Map(), "line_id")).toBeNull()
  })
})

describe("S-03 order token cookies", () => {
  const ref = (n: number) => `ref${String(n).padStart(19, "0")}`

  it("keeps the newest refs and evicts the oldest", () => {
    let index: string | undefined
    const evicted: string[] = []
    for (let n = 1; n <= MAX_ORDER_COOKIES + 2; n++) {
      const result = rememberOrderRef(index, ref(n))
      index = result.index
      evicted.push(...result.evict)
    }
    expect(evicted).toEqual([ref(1), ref(2)])
    expect(index!.split(".")).toEqual([3, 4, 5, 6, 7].map(ref))
  })

  it("moves a restarted ref to the end without duplicates and ignores junk", () => {
    const { index, evict } = rememberOrderRef(
      `${ref(1)}.junk..${ref(2)}`,
      ref(1)
    )
    expect(index).toBe(`${ref(2)}.${ref(1)}`)
    expect(evict).toEqual([])
  })
})

describe("S-04 /switch-market origin check", () => {
  const url = "http://shop.example/switch-market"
  const h = (init: Record<string, string>) => new Headers(init)
  it("requires a same-origin signal", () => {
    expect(isSameOriginPost(h({ origin: "http://shop.example" }), url)).toBe(
      true
    )
    expect(isSameOriginPost(h({ "sec-fetch-site": "same-origin" }), url)).toBe(
      true
    )
    expect(isSameOriginPost(h({ origin: "https://evil.example" }), url)).toBe(
      false
    )
    expect(isSameOriginPost(h({ "sec-fetch-site": "cross-site" }), url)).toBe(
      false
    )
    expect(isSameOriginPost(h({}), url)).toBe(false)
  })
})

describe("B-01 status route failures are temporary, not 'no access'", () => {
  it("maps only 404 to no access", () => {
    expect(statusResult(404, null)).toBeNull()
    expect(statusResult(200, { state: "pending" })).toEqual({
      state: "pending",
    })
  })
  it.each([429, 400, 401, 403, 409, 200])(
    "raises 'unavailable' for %i without data",
    (status) => {
      expect(() => statusResult(status, null)).toThrow(BackendUnavailableError)
    }
  )
})

describe("start route 429 rate_limited", () => {
  it("has its own message in both languages", () => {
    expect(mapBackendError("rate_limited")).toEqual({
      formError: "rate_limited",
    })
    expect(nl.checkout.errors.rate_limited).toMatch(/minuut/)
    expect(de.checkout.errors.rate_limited).toMatch(/Minute/)
  })
})

describe("B-06 payment_pending", () => {
  it("has its own message in both languages", () => {
    expect(mapBackendError("payment_pending")).toEqual({
      formError: "payment_pending",
    })
    expect(nl.checkout.errors.payment_pending).toMatch(/verwerkt/)
    expect(de.checkout.errors.payment_pending).toMatch(/verarbeitet/)
  })
})
