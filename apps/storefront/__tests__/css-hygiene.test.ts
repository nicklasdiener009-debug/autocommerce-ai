// B137-04: no dead CSS and no web-font downloads in the storefront.
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = join(__dirname, "..")
const files: string[] = []
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p)
    else files.push(p)
  }
}
for (const d of ["app", "components", "lib"]) walk(join(root, d))

const code = files
  .filter((f) => /\.(tsx?|mjs)$/.test(f))
  .map((f) => readFileSync(f, "utf8"))
  .join("\n")
const css = files.filter((f) => f.endsWith(".css"))
const classesOf = (file: string) =>
  new Set(
    [
      ...readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        // Skip url(...) and numbers like .5rem.
        .replace(/url\([^)]*\)/g, "")
        .matchAll(/\.([A-Za-z_][\w-]*)/g),
    ].map((m) => m[1])
  )
const esc = (s: string) => s.replace(/[-]/g, "\\-")

describe("CSS hygiene", () => {
  it("finds the stylesheets", () => {
    expect(css.length).toBeGreaterThan(5)
  })

  it.each(css.map((f) => [f.slice(root.length + 1), f]))(
    "%s has no unused class",
    (_name, file) => {
      const isModule = file.endsWith(".module.css")
      const unused = [...classesOf(file)].filter((c) => {
        const n = esc(c)
        if (isModule) {
          // styles.foo, styles["foo"], or a dynamic styles[tone] whose value
          // appears as a string literal somewhere (e.g. tone="warning").
          if (new RegExp(`styles\\.${n}\\b|\\[["'\`]${n}["'\`]\\]`).test(code))
            return false
          return !(
            /styles\[[a-z]/i.test(code) &&
            new RegExp(`["'\`]${n}["'\`]`).test(code)
          )
        }
        return !new RegExp(`["'\`\\s]${n}["'\`\\s]`).test(code)
      })
      expect(unused).toEqual([])
    }
  )

  it("uses system fonts only: no @font-face, @import or font downloads", () => {
    for (const f of css) {
      const text = readFileSync(f, "utf8")
      expect(text).not.toMatch(/@font-face|@import/)
    }
    // next/font would self-host fonts; none are used, so no font request at all.
    expect(code).not.toMatch(/from ["']next\/font/)
    expect(code).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/)
  })
})
