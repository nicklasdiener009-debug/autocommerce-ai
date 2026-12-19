import { canonicaliseEmail, isEmailTwin } from "../../email/canonical"
import { normaliseAddress } from "../../marketing-ops/consent"
import { contactBody, MAX_EMAIL_CHARS } from "../../support-intake/schema"
import { classify } from "../../support/classify"
import { redactForHandoff } from "../../support/handoff"
import { MAX_BODY_CHARS } from "../../../modules/support/service"
import {
  MAX_RAW_TEXT,
  normaliseText,
  stripHtml,
  stripScriptStyle,
} from "../../supplier/normalise/text"

/**
 * B137-02 ReDoS sweep. Regexes that a static analyser (recheck 4) flagged as
 * super-linear and that untrusted input reaches are run through their public
 * functions with the analyser's attack strings pumped to the real input cap.
 * Budgets are wide (CI machines vary): they catch exponential or quadratic
 * blow-ups at the cap, not small slowdowns.
 */

const pump = (prefix: string, unit: string, suffix: string, max: number) =>
  prefix +
  unit.repeat(Math.floor((max - prefix.length - suffix.length) / unit.length)) +
  suffix

function ms(fn: () => unknown): number {
  const t = process.hrtime.bigint()
  try {
    fn()
  } catch {
    // a refusal is fine; only the time counts
  }
  return Number(process.hrtime.bigint() - t) / 1e6
}

describe("email canonicaliser (exponential before B137-02)", () => {
  // Before the fix 28 characters took about 2 s and every extra one doubled it.
  const attacks = [
    "a".repeat(60) + "а@example.com", // Cyrillic a: refused script
    "a".repeat(60) + "\u0000@example.com",
    "x@" + "a".repeat(60) + "а",
    "a".repeat(MAX_EMAIL_CHARS - 13) + "а@example.com",
  ]
  it.each(attacks.map((a) => [a.length, a]))(
    "refuses a %i-character hostile address quickly",
    (_n, raw) => {
      expect(ms(() => canonicaliseEmail(raw))).toBeLessThan(100)
      expect(ms(() => isEmailTwin(raw))).toBeLessThan(100)
      expect(ms(() => normaliseAddress(raw))).toBeLessThan(100)
      expect(canonicaliseEmail(raw)).toBeNull()
    }
  )
  it("the public contact form schema refuses it quickly", () => {
    const body = {
      topic: "question",
      email: "a".repeat(200) + "а@example.com",
      language: "en",
      message: "hi",
    }
    expect(ms(() => contactBody.safeParse(body))).toBeLessThan(200)
    expect(contactBody.safeParse(body).success).toBe(false)
  })
  it("keeps accepting ASCII and Latin-script addresses", () => {
    expect(canonicaliseEmail("Jürgen.Müller@Müller-Bau.de")).toBe(
      "jürgen.müller@xn--mller-bau-q9a.de"
    )
    expect(canonicaliseEmail("a+b@example.com")).toBe("a+b@example.com")
    expect(canonicaliseEmail("а@example.com")).toBeNull()
  })
})

describe("supplier HTML stripping (quadratic before B137-02)", () => {
  const OLD = /<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi
  it("matches the old regex exactly on random markup", () => {
    const parts = [
      "<script",
      "<style",
      "<SCRIPT",
      "<scripts",
      "</script>",
      "</STYLE >",
      "</style",
      ">",
      "<",
      "a",
      " ",
      "\n",
      "<b>",
      "x>y",
    ]
    let seed = 7
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed % n
    }
    for (let i = 0; i < 5000; i++) {
      let s = ""
      const len = rnd(12)
      for (let j = 0; j < len; j++) s += parts[rnd(parts.length)]
      expect(stripScriptStyle(s)).toBe(s.replace(OLD, " "))
    }
  })
  it.each([
    ["unclosed style openings", pump("P", "<STYLE\tI", "", MAX_RAW_TEXT)],
    ["unclosed script openings", pump("", "<script ", "", MAX_RAW_TEXT)],
    ["one style, no close", pump("<style>", "a", "", MAX_RAW_TEXT)],
    ["lt run", "<".repeat(MAX_RAW_TEXT)],
  ])("%s at the raw text cap", (_n, text) => {
    expect(ms(() => stripHtml(text))).toBeLessThan(250)
    expect(ms(() => normaliseText(text, { multiline: true }))).toBeLessThan(500)
  })
})

describe("support text at the stored body cap (B137-02 Low: quadratic, bounded)", () => {
  const C = MAX_BODY_CHARS
  const attacks: [string, string][] = [
    ["leet run", "$".repeat(C)],
    ["amount commas", pump("", ",0,", "\u00000€", C)],
    ["tag tabs", pump("<", "\t", "\u0000", C)],
    ["cr run", "\r".repeat(C)],
    ["order tabs", pump("order\t", "\t", "s", C)],
    ["token run", pump("0", "-0", "", C)],
  ]
  it.each(attacks)("classify: %s", (_n, text) => {
    expect(ms(() => classify(text, "en"))).toBeLessThan(4000)
  })
  it.each(attacks)("handoff excerpt: %s", (_n, text) => {
    expect(ms(() => redactForHandoff(text))).toBeLessThan(1000)
  })
})
