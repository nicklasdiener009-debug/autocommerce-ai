// B179-02: deterministic keyboard/focus guards over the cart, checkout and
// order-status sources (axe in e2e/a11y.spec.ts covers rendered pages).
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = join(__dirname, "..")

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

const files = [...walk(join(root, "components")), ...walk(join(root, "app"))]
const tsx = files.filter((f) => f.endsWith(".tsx"))
const css = files.filter((f) => f.endsWith(".css"))

describe("keyboard and focus guards", () => {
  it("never uses a positive tabIndex (DOM order is tab order)", () => {
    const bad = tsx.filter((f) =>
      /tabIndex=\{?\s*[1-9]/.test(readFileSync(f, "utf8"))
    )
    expect(bad).toEqual([])
  })

  it("removes an outline only on main:focus (programmatic focus target)", () => {
    const offenders: string[] = []
    for (const f of css) {
      const src = readFileSync(f, "utf8")
      for (const m of src.matchAll(
        /([^{}]+)\{[^}]*outline:\s*(none|0)\b[^}]*\}/g
      )) {
        if (m[1].trim() !== "main:focus") offenders.push(`${f}: ${m[1].trim()}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it("keeps the global focus-visible ring", () => {
    const src = readFileSync(join(root, "app/globals.css"), "utf8")
    expect(src).toMatch(/:focus-visible\s*\{[^}]*outline:\s*3px solid/)
  })

  it("every editable checkout input has an autocomplete attribute", () => {
    const src = readFileSync(join(root, "components/CheckoutForm.tsx"), "utf8")
    const inputs = [...src.matchAll(/<input\b[^>]*>/g)].map((m) => m[0])
    const visible = inputs.filter((i) => !/type="hidden"|\breadOnly\b/.test(i))
    expect(visible.length).toBeGreaterThan(0)
    for (const i of visible) expect(i).toMatch(/autoComplete=/)
  })

  it("buttons in cart and checkout components declare a type", () => {
    for (const f of [
      "CartContents.tsx",
      "CheckoutForm.tsx",
      "QuantitySelect.tsx",
    ]) {
      const src = readFileSync(join(root, "components", f), "utf8")
      for (const m of src.matchAll(/<button\b[^>]*>/g)) {
        expect(m[0], `${f}: ${m[0]}`).toMatch(/\btype=/)
      }
    }
  })
})
