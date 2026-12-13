import { readFileSync } from "node:fs"
import { SRC, callText, lineOf, listTs, rel, stripComments } from "./scan"

/**
 * B142-03 (c): no log call may pass a raw e-mail, address, phone, name or a
 * whole object. `formatLog` already redacts values that do not look like
 * identifiers; this grep-based check catches the call sites that would put
 * such data into a plain `logger.*` / `console.*` string, or hand formatLog a
 * person-shaped field. Extends the redaction tests (B120-04 on its branch).
 */
const LOG_CALL =
  /(?:\bformatLog|\b(?:logger|log|console|this\.logger)\s*\.\s*(?:info|warn|error|debug|log))\s*\(/g

const PII_WORDS =
  /\b(email|e_mail|emailAddress|address|shipping_address|billing_address|phone|telephone|first_name|last_name|full_name|postal_code|postcode|iban|password|token|secret)\b/i
const WHOLE_OBJECT =
  /\.\.\.\s*(?:req\.body|req\.query|body|payload|customer|order|cart|address|input)\b|JSON\.stringify\s*\(|\b(?:req\.body|req\.headers)\b/

/** A flagged call is accepted only when it contains this text, with the reason it is safe. */
const ALLOWED: Record<string, { contains: string; why: string }> = {
  "lib/research/run.ts": {
    contains: "research run lock release failed",
    why: "logs level, a fixed message and the error class name only",
  },
}

export function piiLogCalls(source: string): { line: number; call: string }[] {
  const clean = stripComments(source)
  const out: { line: number; call: string }[] = []
  let coveredUntil = -1
  for (const m of clean.matchAll(LOG_CALL)) {
    if (m.index! < coveredUntil) continue // nested (formatLog inside logger.x): the outer call covers it
    const open = m.index! + m[0].length - 1
    const call = callText(clean, open)
    coveredUntil = open + call.length
    // Only code outside string literals counts for field names; strings are the message text.
    const code = call.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""')
    if (PII_WORDS.test(code) || WHOLE_OBJECT.test(code))
      out.push({
        line: lineOf(clean, m.index!),
        call: call.replace(/\s+/g, " "),
      })
  }
  return out
}

describe("B142-03 log calls carry no personal data", () => {
  it("the scanner flags e-mail, address, spread and stringify arguments", () => {
    expect(
      piiLogCalls('logger.info(formatLog("a", "b", { email: c.email }))')
    ).toHaveLength(1)
    expect(piiLogCalls('console.log("x", JSON.stringify(order))')).toHaveLength(
      1
    )
    expect(
      piiLogCalls('logger.warn(formatLog("a", "b", { ...req.body }))')
    ).toHaveLength(1)
    expect(piiLogCalls('log("warn", "x", { shipping_address })')).toHaveLength(
      0
    ) // not a log sink name; covered by formatLog redaction
    expect(
      piiLogCalls('formatLog("s", "e", { shipping_address: a })')
    ).toHaveLength(1)
  })

  it("it ignores field names that only appear in message text or comments", () => {
    expect(piiLogCalls('logger.info("no email was sent")')).toHaveLength(0)
    expect(
      piiLogCalls(
        '// logger.info(email)\nlogger.info(formatLog("a", "b", { order_id: o }))'
      )
    ).toHaveLength(0)
  })

  it("no log call in src passes e-mail, address, phone, name, secret fields or whole objects", () => {
    const bad: string[] = []
    for (const f of listTs(SRC)) {
      const allowed = ALLOWED[rel(f)]
      for (const c of piiLogCalls(readFileSync(f, "utf8")))
        if (!allowed || !c.call.includes(allowed.contains))
          bad.push(`${rel(f)}:${c.line} ${c.call}`)
    }
    expect(bad).toEqual([])
  })
})
