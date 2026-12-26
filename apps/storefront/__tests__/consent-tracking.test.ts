// B184-04: the storefront loads no analytics or third-party script, so nothing
// can run before consent. Marketing consent itself lives in the backend
// (double opt-in, withdrawal, send check) and is covered there.
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { CSP_REPORT_ONLY, securityHeaders } from "@/next.config"

const root = resolve(__dirname, "..")
function files(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) files(p, out)
    else if (/\.(tsx?|jsx?|html)$/.test(n)) out.push(p)
  }
  return out
}
const source = ["app", "components", "lib", "proxy.ts"].flatMap((d) => {
  const p = join(root, d)
  return statSync(p).isDirectory() ? files(p) : [p]
})
const text = source.map((f) => [f, readFileSync(f, "utf8")] as const)

const TRACKERS =
  /googletagmanager|google-analytics|gtag\(|fbq\(|connect\.facebook|hotjar|plausible|segment\.com|mixpanel|clarity\.ms|doubleclick|matomo|posthog|sentry\.io|@vercel\/analytics|@next\/third-parties/i

describe("B184-04 no tracking before consent", () => {
  it("storefront source references no analytics or tracker", () => {
    expect(text.length).toBeGreaterThan(20)
    const hits = text.filter(([, t]) => TRACKERS.test(t)).map(([f]) => f)
    expect(hits).toEqual([])
  })

  it("never uses next/script and the only inline script is JSON-LD data", () => {
    for (const [f, t] of text) {
      expect(t, f).not.toMatch(/from ["']next\/script["']/)
      for (const m of t.matchAll(/<script\b[^>]*>?/g)) {
        expect(m[0], f).toContain("application/ld+json")
        expect(m[0], f).not.toMatch(/\bsrc=/)
      }
    }
  })

  it("storefront code sets no cookie by hand beyond the server-side ones", () => {
    const hits = text
      .filter(
        ([f, t]) => !f.endsWith("cookies.ts") && /document\.cookie/.test(t)
      )
      .map(([f]) => f)
    expect(hits).toEqual([])
  })

  it("the CSP allows no third-party script or connect origin", () => {
    for (const d of ["script-src", "connect-src"]) {
      const dir = CSP_REPORT_ONLY.split("; ").find((x) => x.startsWith(d))!
      expect(dir, d).not.toMatch(/https?:|\*/)
    }
    expect(securityHeaders.length).toBeGreaterThan(0)
  })
})
