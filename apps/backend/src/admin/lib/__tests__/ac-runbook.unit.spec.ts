import { readFileSync } from "node:fs"
import { join } from "node:path"
import { EXCEPTION_KINDS } from "../../../modules/ops-exception/rules"
import { RUNBOOK_URL, runbookHref } from "../ac-runbook"

const doc = readFileSync(
  join(__dirname, "../../../../../../docs/operations/exception-runbook.md"),
  "utf8"
)

describe("exception runbook links", () => {
  it("every exception kind has a heading in the runbook", () => {
    for (const kind of EXCEPTION_KINDS)
      expect(doc).toMatch(new RegExp(`^### ${kind}$`, "m"))
  })

  it("the runbook has no heading for a kind that no longer exists", () => {
    const headings = [...doc.matchAll(/^### (\w+)$/gm)].map((m) => m[1])
    for (const h of headings) expect(EXCEPTION_KINDS).toContain(h)
  })

  it("links to the kind's anchor and falls back safely", () => {
    expect(runbookHref("refund_failed")).toBe(`${RUNBOOK_URL}#refund_failed`)
    expect(runbookHref('x"><script>')).toBe(RUNBOOK_URL)
  })
})
