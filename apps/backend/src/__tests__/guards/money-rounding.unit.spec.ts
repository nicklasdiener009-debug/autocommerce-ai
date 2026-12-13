import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { SRC, lineOf, listTs, rel, stripComments } from "./scan"

/**
 * B142-03 (a): money is never rounded with `Math.round(` or `toFixed(` outside
 * the helper files below (the toMinor/toCents lesson of B122-05b: float
 * rounding of money hid cent errors). Scanned: the money libraries and every
 * module. A file may keep a listed number of uses; a new use anywhere, or one
 * more in a listed file, fails the test. Display-only formatting is listed too.
 */
const ROOTS = [
  "lib/pricing",
  "lib/finance",
  "lib/invoicing",
  "lib/payments",
  "lib/post-purchase",
  "lib/store-pricing",
  "lib/currency",
  "lib/checkout",
  "workflows",
  "modules",
]

const ALLOWED: Record<string, { uses: number; why: string }> = {
  "lib/invoicing/calc.ts": {
    uses: 2,
    why: "helper: the one place decimal amounts become minor units (toMinor)",
  },
  "lib/invoicing/document.ts": {
    uses: 1,
    why: "FINDING: proportional gross of a partial quantity; integer math with a remainder rule would be exact",
  },
  "lib/invoicing/issue.ts": {
    uses: 2,
    why: "FINDING: unit gross = gross / qty (quantity coercion + per-unit rounding); not trivial to fix without an invoice rule decision",
  },
  "modules/catalogue-import/lib/plan.ts": {
    uses: 1,
    why: "display normalisation of supplier prices for diffing, never a ledger amount",
  },
  "modules/notifications/templates/owner-digest.ts": {
    uses: 2,
    why: "display only: owner digest text (amounts are summed as bigint before)",
  },
}

export const MONEY_ROUNDING = /\bMath\s*\.\s*round\s*\(|\.\s*toFixed\s*\(/g

export function roundingUses(source: string): number[] {
  const clean = stripComments(source)
  return [...clean.matchAll(MONEY_ROUNDING)].map((m) => lineOf(clean, m.index!))
}

describe("B142-03 money rounding guard", () => {
  it("the scanner finds Math.round and toFixed but not comments", () => {
    expect(roundingUses("const a = Math.round(x * 100)")).toEqual([1])
    expect(roundingUses("x\n  .toFixed(2)\nMath .round (y)")).toEqual([2, 3])
    expect(roundingUses("// Math.round(x)\n/* v.toFixed(2) */")).toEqual([])
  })

  it("no Math.round( or toFixed( on money outside the allow-listed files", () => {
    const found: Record<string, number[]> = {}
    for (const root of ROOTS.filter((r) => existsSync(join(SRC, r))))
      for (const f of listTs(join(SRC, root))) {
        const lines = roundingUses(readFileSync(f, "utf8"))
        if (lines.length) found[rel(f)] = lines
      }
    const violations = Object.entries(found)
      .filter(([f, lines]) => lines.length > (ALLOWED[f]?.uses ?? 0))
      .map(([f, lines]) => `${f}:${lines.join(",")}`)
    expect(violations).toEqual([])
  })

  it("the allow-list has no stale entries (a fixed file must leave the list)", () => {
    const stale = Object.entries(ALLOWED)
      .filter(([f, a]) => {
        const uses = roundingUses(readFileSync(join(SRC, f), "utf8")).length
        return uses !== a.uses
      })
      .map(([f]) => f)
    expect(stale).toEqual([])
  })
})
