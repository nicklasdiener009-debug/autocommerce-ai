import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { securityHeaders } from "../next.config"
import { legalDoc } from "@/lib/legal"
import {
  baseCookieOptions,
  cartCookieOptions,
  localeCookieOptions,
  orderCookieOptions,
} from "@/lib/cookies"
import { readSeller } from "@/lib/legal-content/seller"

// B168-01. The storefront promises "only strictly necessary cookies, no
// tracking, no banner" (legal cookies page). These tests fail when code adds
// client-side storage, a third-party script or an undeclared cookie, so the
// promise cannot silently break. They do not replace a browser check.
const ROOT = join(__dirname, "..")
const DIRS = ["app", "components", "lib"]

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return n === "__tests__" ? [] : sources(p)
    return /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : []
  })
}
const FILES = DIRS.flatMap((d) => sources(join(ROOT, d)))
const code = new Map(FILES.map((f) => [f, readFileSync(f, "utf8")]))

describe("no non-essential storage or scripts", () => {
  it.each([
    ["document.cookie", /document\.cookie/],
    ["localStorage", /localStorage/],
    ["sessionStorage", /sessionStorage/],
    ["indexedDB", /indexedDB/],
    ["next/script", /from ["']next\/script["']/],
    ["external script src", /<script[^>]+src=/],
    ["tag manager or analytics", /googletagmanager|google-analytics|gtag\(|fbq\(|plausible|matomo|hotjar|segment\.com/i],
  ])("no %s", (_name, re) => {
    const hits = [...code].filter(([, s]) => re.test(s)).map(([f]) => f.replace(ROOT, ""))
    expect(hits).toEqual([])
  })

  it("inline scripts are JSON-LD only", () => {
    for (const [f, s] of code) {
      for (const m of s.matchAll(/<script\b([^>]*)>/g)) {
        expect(m[1], f).toContain("application/ld+json")
      }
    }
  })

  it("the CSP allows no third-party script source", () => {
    const csp = securityHeaders.find((h) => h.key === "Content-Security-Policy")!.value
    expect(csp).not.toMatch(/script-src/)
    expect(csp).toContain("frame-ancestors 'none'")
  })
})

describe("cookies written by the code match the cookies page", () => {
  const cookieLib = code.get(join(ROOT, "lib/cookies.ts"))!
  const declared = [
    ...cookieLib.matchAll(/(?:COOKIE|INDEX_COOKIE|COOKIE_PREFIX)\s*=\s*"([a-z_]+)"/g),
  ].map((m) => m[1])

  it("finds the cookie names in lib/cookies.ts", () => {
    expect(declared.sort()).toEqual(["ac_cart", "ac_locale", "ac_order_", "ac_orders"])
  })

  it("every cookie name is listed in the NL and DE cookie text", () => {
    const seller = readSeller({})
    for (const locale of ["nl", "de"] as const) {
      const doc = legalDoc(locale, "cookies", seller)
      const text = doc.sections.flatMap((s) => [...s.paragraphs, ...(s.items ?? [])]).join("\n")
      for (const name of declared) expect(text, `${locale} ${name}`).toContain(name)
    }
  })

  it("the cookie text makes the no-tracking promise this test enforces", () => {
    const doc = legalDoc("nl", "cookies", readSeller({}))
    expect(doc.sections[0].paragraphs.join(" ")).toMatch(/geen tracking/)
  })

  it("cookies are written only server side, httpOnly, at most one year", () => {
    for (const o of [cartCookieOptions(), orderCookieOptions(), localeCookieOptions()]) {
      expect(o.httpOnly).toBe(true)
      expect(o.sameSite).toBe("lax")
      expect(o.maxAge).toBeLessThanOrEqual(60 * 60 * 24 * 365)
    }
    expect(baseCookieOptions(true).secure).toBe(true)
  })

  it("every cookie written in app/lib code uses a declared name", () => {
    const writers = [...code].filter(([, s]) => /\.set\(\s*(CART_COOKIE|LOCALE_COOKIE|ORDER_INDEX_COOKIE|orderCookieName)|Set-Cookie/.test(s))
    for (const [f, s] of writers) {
      for (const m of s.matchAll(/\bstore\.set\(\s*([A-Za-z_"]+)/g)) {
        expect(["CART_COOKIE", "LOCALE_COOKIE", "ORDER_INDEX_COOKIE", "orderCookieName"], f).toContain(m[1])
      }
    }
  })
})
