import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = join(__dirname, "..")
const css = readFileSync(join(root, "app/globals.css"), "utf8")

function token(name: string): string {
  const match = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6});`))
  if (!match) throw new Error(`token --${name} not found`)
  return match[1]
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe("WCAG 2.1 AA colour tokens", () => {
  const surfaces = ["surface", "bg"]

  it.each(surfaces)("text and muted text reach 4.5:1 on %s", (surface) => {
    expect(contrast(token("text"), token(surface))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(token("muted"), token(surface))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(token("accent"), token(surface))).toBeGreaterThanOrEqual(4.5)
  })

  it.each(surfaces)("focus ring and control borders reach 3:1 on %s (1.4.11)", (surface) => {
    expect(contrast(token("focus"), token(surface))).toBeGreaterThanOrEqual(3)
    expect(contrast(token("control-border"), token(surface))).toBeGreaterThanOrEqual(3)
  })

  it("status colours reach 4.5:1 on their backgrounds", () => {
    for (const tone of ["success", "warning", "danger"]) {
      expect(
        contrast(token(`${tone}-text`), token(`${tone}-bg`))
      ).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrast(token("accent-contrast"), token("accent"))).toBeGreaterThanOrEqual(4.5)
  })
})
