import { describe, expect, it } from "vitest"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import { fill } from "@/i18n/types"
import { readFileSync } from "node:fs"

type Tree = { [key: string]: string | Tree }

function flatten(tree: Tree, prefix = ""): Record<string, string> {
  return Object.entries(tree).reduce<Record<string, string>>(
    (acc, [key, value]) => {
      const path = prefix ? `${prefix}.${key}` : key
      if (typeof value === "string") acc[path] = value
      else Object.assign(acc, flatten(value, path))
      return acc
    },
    {}
  )
}

const flatNl = flatten(nl as unknown as Tree)
const flatDe = flatten(de as unknown as Tree)
const placeholders = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

describe("dictionaries", () => {
  it("have identical keys (also enforced by the shared Dictionary type)", () => {
    expect(Object.keys(flatNl).sort()).toEqual(Object.keys(flatDe).sort())
  })

  it("have no empty strings", () => {
    for (const [key, value] of [
      ...Object.entries(flatNl),
      ...Object.entries(flatDe),
    ]) {
      expect(value.trim(), key).not.toBe("")
    }
  })

  it("use the same placeholders in both languages", () => {
    for (const key of Object.keys(flatNl)) {
      expect(placeholders(flatDe[key]), key).toEqual(placeholders(flatNl[key]))
    }
  })

  it("contain no English customer-facing words", () => {
    const english =
      /\b(the|and|your|please|cart|checkout|order|payment|error|loading|add|remove|shipping|back|home|try again|not found)\b/i
    for (const [key, value] of [
      ...Object.entries(flatNl),
      ...Object.entries(flatDe),
    ]) {
      expect(english.test(value), `${key}: ${value}`).toBe(false)
    }
  })

  it("are marked for native-speaker review", () => {
    for (const file of ["nl.ts", "de.ts"]) {
      const source = readFileSync(
        new URL(`../i18n/${file}`, import.meta.url),
        "utf8"
      )
      expect(source.split("\n").slice(0, 3).join("\n")).toContain(
        "review: needed"
      )
    }
  })

  it("fills placeholders and leaves unknown ones", () => {
    expect(fill("Aantal voor {title}", { title: "Mok" })).toBe(
      "Aantal voor Mok"
    )
    expect(fill("{a} {b}", { a: 1 })).toBe("1 {b}")
  })
})
