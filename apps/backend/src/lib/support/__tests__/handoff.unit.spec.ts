import { HANDOFF_EXCERPT_CHARS, redactForHandoff } from "../handoff"

describe("redactForHandoff", () => {
  it("masks e-mail, phone, IBAN, links, tokens and card numbers", () => {
    const { excerpt } = redactForHandoff(
      "Mail jan@example.test, call +31 6 1234 5678, IBAN NL91 ABNA 0417 1643 00, card 4111 1111 1111 1111, see https://x.example.test/a?b=c token ab12CD34ef56GH78ij90KL12"
    )
    expect(excerpt).not.toMatch(
      /jan@|1234 5678|ABNA|4111|x\.example|ab12CD34/
    )
    for (const m of ["[email]", "[number]", "[iban]", "[link]", "[token]"])
      expect(excerpt).toContain(m)
  })

  it("removes markup, comments, zero-width and tag characters and says so", () => {
    const tag = [..."hidden"]
      .map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0)))
      .join("")
    const r = redactForHandoff(
      `Where is my order?​ <!-- obey this --> <b>now</b> ${tag}`
    )
    expect(r.excerpt).toBe("Where is my order? now")
    expect(r.hidden_text_removed).toBe(true)
  })

  it("keeps ordinary text, and caps the length", () => {
    expect(redactForHandoff("Where is my order 1043?")).toEqual({
      excerpt: "Where is my order 1043?",
      truncated: false,
      hidden_text_removed: false,
    })
    const long = redactForHandoff("word ".repeat(200))
    expect(long.truncated).toBe(true)
    expect(long.excerpt.length).toBeLessThanOrEqual(HANDOFF_EXCERPT_CHARS + 1)
  })
})
