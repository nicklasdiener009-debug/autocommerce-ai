import { render } from "../templates"
import { SUPPORT_REPLY } from "../templates/support-reply"

const opts = { envLabel: "TEST", supportContact: "support@example.test" }

describe("support-reply template (AG-010-36)", () => {
  it("renders the stored text as escaped plain text with the env label", () => {
    const r = render(
      SUPPORT_REPLY,
      { language: "de", reference: "scase_1", body: "Hi <b>x</b>\nline 2" },
      opts
    )
    expect(r.subject).toBe("[TEST] Antwort auf deine Anfrage (scase_1)")
    expect(r.text).toContain("Hi <b>x</b>\nline 2")
    expect(r.html).toContain("Hi &lt;b&gt;x&lt;/b&gt;")
    expect(r.html).not.toContain("<b>x</b>")
  })

  it("keeps header injection out of the subject and falls back to nl", () => {
    const r = render(
      SUPPORT_REPLY,
      { language: "xx", reference: "a\r\nBcc: evil@example.test", body: "b" },
      opts
    )
    expect(r.subject).not.toMatch(/[\r\n]/)
    expect(r.subject.startsWith("[TEST] Antwoord op je vraag")).toBe(true)
  })
})
