// B182-05: one test per security header / cookie / CORS rule.
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { HSTS, securityHeaders, CSP_REPORT_ONLY } from "@/next.config"
import { baseCookieOptions } from "@/lib/cookies"

const header = (k: string) => securityHeaders.find((h) => h.key === k)?.value

describe("B182-05 storefront headers", () => {
  it("HSTS is one year without includeSubDomains or preload", () => {
    expect(HSTS).toMatch(/^max-age=\d{7,}$/)
    expect(HSTS.toLowerCase()).not.toContain("includesubdomains")
    expect(HSTS.toLowerCase()).not.toContain("preload")
  })

  it("an enforced CSP is present and has no unsafe-eval or wildcard script source", () => {
    const csp = header("Content-Security-Policy")
    expect(csp).toBeTruthy()
    expect(csp).toContain("frame-ancestors 'none'")
    for (const v of [csp!, CSP_REPORT_ONLY]) {
      expect(v).not.toContain("unsafe-eval")
      expect(v).not.toMatch(/script-src[^;]*(\*|http:)/)
    }
  })

  it("the report-only CSP restricts default-src and objects", () => {
    expect(CSP_REPORT_ONLY).toContain("default-src 'self'")
    expect(CSP_REPORT_ONLY).toContain("object-src 'none'")
  })

  it("sets nosniff, frame denial and a referrer policy", () => {
    expect(header("X-Content-Type-Options")).toBe("nosniff")
    expect(header("X-Frame-Options")).toBe("DENY")
    expect(header("Referrer-Policy")).toBe("strict-origin-when-cross-origin")
  })

  it("cookies are HttpOnly, SameSite and Secure in production", () => {
    const prod = baseCookieOptions(true)
    expect(prod.httpOnly).toBe(true)
    expect(prod.secure).toBe(true)
    expect(["lax", "strict"]).toContain(prod.sameSite)
    expect(baseCookieOptions(false).httpOnly).toBe(true)
  })
})

describe("B182-05 backend CORS config", () => {
  const files = [
    "../../backend/.env.example",
    "../../../docs/operations/staging/staging.env.example",
  ]
  for (const f of files) {
    it(`${f} has no wildcard CORS origin`, () => {
      const text = readFileSync(resolve(__dirname, f), "utf8")
      const lines = text
        .split("\n")
        .filter((l) => /^(STORE|ADMIN|AUTH)_CORS=/.test(l))
      expect(lines.length).toBeGreaterThan(0)
      for (const l of lines) expect(l).not.toMatch(/=\s*\*|,\s*\*|\*\s*(,|$)/)
    })
  }
})
