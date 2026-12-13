import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"

/** B146-02: terms from docs/glossary-nl-de.md; the forbidden list is shared with the backend mail test. */
const forbidden = JSON.parse(
  readFileSync(join(__dirname, "../../../docs/glossary-forbidden.json"), "utf8")
) as {
  "de-DE": Record<string, string>
  "nl-NL": Record<string, string>
  english: string[]
}

type Tree = { [key: string]: string | Tree }
/** Customer-facing legal page titles keep the conventional legal wording (B120-07 L2). */
const EXEMPT_KEYS = new Set(["legal.shipping"])
const strings = (t: Tree, prefix = ""): string[] =>
  Object.entries(t).flatMap(([k, v]) =>
    typeof v === "string"
      ? EXEMPT_KEYS.has(prefix + k)
        ? []
        : [v]
      : strings(v, `${prefix}${k}.`)
  )

const cases = [
  ["de-DE", strings(de as unknown as Tree)],
  ["nl-NL", strings(nl as unknown as Tree)],
] as const

describe.each(cases)("glossary %s", (locale, texts) => {
  const body = texts.join("\n")
  it.each(Object.entries(forbidden[locale]))(
    "does not use %s (use %s)",
    (bad) => {
      expect(body).not.toMatch(new RegExp(`\\b${bad}`))
    }
  )
  it("has no English UI words from the list", () => {
    const re = new RegExp(`\\b(${forbidden.english.join("|")})\\b`)
    const hits = texts.filter((t) => re.test(t.replace(/\{\w+\}/g, "")))
    expect(hits).toEqual([])
  })
})
