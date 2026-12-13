import { readdirSync, readFileSync, statSync } from "fs"
import { join } from "path"
import en from "../../i18n/json/en.json"

// Static a11y guards for the control centre screens (B140-04).
const root = join(__dirname, "../../routes/control-centre")
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".tsx") ? [p] : []
  })
}
const all = files(root).map((p) => ({ p, s: readFileSync(p, "utf8") }))
const ui = readFileSync(join(root, "components/ac-ui.tsx"), "utf8")

describe("control centre accessibility guards", () => {
  it("scrollable <pre> blocks are keyboard focusable", () => {
    for (const { p, s } of all) {
      for (const m of s.matchAll(/<pre\b[^>]*>/g)) {
        if (/overflow-auto/.test(m[0]))
          expect([p, /tabIndex=\{0\}/.test(m[0])]).toEqual([p, true])
      }
    }
    // approvals/finance JSON blocks (tag spans lines) also carry a label
    for (const f of ["approvals/page.tsx", "finance/page.tsx"]) {
      const s = readFileSync(join(root, f), "utf8")
      expect(s).toMatch(
        /<pre\s+tabIndex=\{0\}\s+aria-label=\{t\("acControl\.common\.jsonAria"\)\}/
      )
    }
  })

  it("DataTable has caption, column scope and a focusable labelled scroll region", () => {
    expect(ui).toMatch(/<caption className="sr-only">/)
    expect(ui).toMatch(/scope="col"/)
    expect(ui).toMatch(/role="region"/)
    expect(ui).toMatch(/aria-label=\{caption\}/)
    expect(ui).toMatch(/tabIndex=\{0\}/)
  })

  it("low-contrast text-ui-fg-muted is not used for readable text", () => {
    for (const { p, s } of all)
      expect([p, s.includes("text-ui-fg-muted")]).toEqual([p, false])
  })

  it("a disabled ConfirmButton exposes its reason to assistive tech", () => {
    expect(ui).toMatch(/aria-describedby=\{[\s\S]*?-why/)
    expect(ui).toMatch(/className="sr-only"/)
  })

  it("repeated row buttons carry the row identity in their name", () => {
    const s = readFileSync(join(root, "support/page.tsx"), "utf8")
    expect(s).toContain('aria-label={t("acControl.support.openCase"')
    expect((en as any).acControl.support.openCase).toContain("{{id}}")
    expect((en as any).acControl.common.jsonAria).toBeTruthy()
  })

  it("every form control has a label (no bare input/select/textarea)", () => {
    for (const { p, s } of all) {
      for (const m of s.matchAll(/<(input|select|textarea)\b[^>]*>/g)) {
        const wrapped =
          /<label[^>]*>\s*<input/.test(s) ||
          /id=\{/.test(m[0]) ||
          /aria-label/.test(m[0])
        expect([p, wrapped]).toEqual([p, true])
      }
    }
  })
})
