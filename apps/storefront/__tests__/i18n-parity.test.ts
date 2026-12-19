import { describe, expect, it } from "vitest"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import ts from "typescript"
import { locales } from "@/i18n/config"
import { dictionaries } from "@/i18n"
import { legalPages } from "@/lib/legal"
import { nlDoc } from "@/lib/legal-content/content-nl"
import { deDoc } from "@/lib/legal-content/content-de"
import type { Seller } from "@/lib/legal-content/seller"
import type { LegalDoc } from "@/lib/legal-content/types"

// B164-01: key parity across every shipped storefront locale, parity of the
// legal page structure, and a guard against hard-coded user-visible strings.
// The storefront ships NL and DE only (lib i18n/config.ts); EN is not a
// storefront locale, so no EN dictionary is expected.

type Tree = { [key: string]: string | Tree }
function flatten(tree: Tree, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof value === "string") out[path] = value
    else Object.assign(out, flatten(value, path))
  }
  return out
}

describe("dictionary key parity across every configured locale", () => {
  const flats = locales.map(
    (l) => [l, flatten(dictionaries[l] as unknown as Tree)] as const
  )
  it("has one dictionary per locale", () => {
    for (const l of locales) expect(dictionaries[l], l).toBeTruthy()
  })
  it("every locale has exactly the union of all keys", () => {
    const union = new Set(flats.flatMap(([, f]) => Object.keys(f)))
    for (const [l, f] of flats) {
      const missing = [...union].filter((k) => !(k in f))
      expect(missing, `${l} is missing keys`).toEqual([])
    }
  })
  it("no value is left identical across locales for long copy (untranslated)", () => {
    const [, first] = flats[0]
    const same: string[] = []
    for (const [key, value] of Object.entries(first)) {
      if (value.length < 40 || !value.includes(" ")) continue
      if (flats.slice(1).some(([, f]) => f[key] === value)) same.push(key)
    }
    expect(same).toEqual([])
  })
})

describe("legal documents have the same structure in NL and DE", () => {
  const seller: Seller = {
    name: "Test BV",
    address: "Teststraat 1",
    email: "a@example.test",
    phone: "+31000000",
    kvk: "000",
    vatId: "NL000",
    representative: "R",
    register: "HRB 1",
  } as unknown as Seller
  const shape = (d: LegalDoc) =>
    d.sections.map((s) => [s.paragraphs.length, s.items?.length ?? 0])
  // Known, documented gaps (counsel owns legal wording, so no text is invented
  // here). Each entry pins the exact current DE shape; when counsel closes the
  // gap the test fails and the entry must be deleted.
  //  - imprint: KvK number is NL-only (no DE equivalent), so DE has 1 item less.
  //  - terms: DE has no "Klachten" (complaints) section and one paragraph less
  //    in section 2. Proposed counsel check, see reports-0915/B164-01.md.
  const KNOWN_DE_SHAPE: Record<string, number[][]> = {
    imprint: [
      [2, 3],
      [1, 0],
      [1, 0],
    ],
    terms: [
      [2, 0],
      [1, 0],
      [1, 0],
      [1, 0],
      [1, 0],
      [1, 0],
      [1, 0],
      [1, 0],
    ],
  }
  for (const page of legalPages) {
    it(`${page}: same sections, paragraph and item counts, no empty text`, () => {
      const nl = nlDoc(page, seller)
      const de = deDoc(page, seller)
      if (KNOWN_DE_SHAPE[page]) {
        expect(shape(de), `${page} DE (known gap changed?)`).toEqual(
          KNOWN_DE_SHAPE[page]
        )
        expect(shape(de)).not.toEqual(shape(nl))
      } else {
        expect(shape(de), page).toEqual(shape(nl))
      }
      for (const d of [nl, de])
        for (const s of d.sections) {
          expect(s.heading.trim(), page).not.toBe("")
          for (const t of [...s.paragraphs, ...(s.items ?? [])])
            expect(t.trim(), page).not.toBe("")
        }
    })
  }
})

// --- hard-coded user-visible strings -------------------------------------
const ATTRS = new Set(["aria-label", "alt", "placeholder", "title", "label"])
const hasWords = (s: string) => /[A-Za-zÄÖÜäöüß]{3,}/.test(s)

export function findHardcoded(source: string, file = "x.tsx"): string[] {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  )
  const hits: string[] = []
  const visit = (n: ts.Node) => {
    if (ts.isJsxText(n)) {
      const t = n.getText().trim()
      if (t && hasWords(t)) hits.push(t)
    } else if (
      ts.isJsxAttribute(n) &&
      ATTRS.has(n.name.getText()) &&
      n.initializer &&
      ts.isStringLiteral(n.initializer) &&
      hasWords(n.initializer.text)
    ) {
      hits.push(`${n.name.getText()}="${n.initializer.text}"`)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return hits
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    if (f === "node_modules" || f === ".next") return []
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".tsx") ? [p] : []
  })
}

describe("no hard-coded user-visible strings in components and pages", () => {
  it("detector flags text nodes and accessible attributes (self-test)", () => {
    expect(findHardcoded("const a = <p>Hello world</p>")).toEqual([
      "Hello world",
    ])
    expect(findHardcoded('const a = <img alt="Foto" />')).toEqual([
      'alt="Foto"',
    ])
    expect(findHardcoded("const a = <p>{t.x}</p>")).toEqual([])
  })
  it("finds none in components/ and app/", () => {
    const root = new URL("..", import.meta.url).pathname
    const bad: string[] = []
    for (const dir of ["components", "app"])
      for (const f of walk(join(root, dir)))
        for (const h of findHardcoded(readFileSync(f, "utf8"), f))
          bad.push(`${relative(root, f)}: ${h}`)
    expect(bad).toEqual([])
  })
})
