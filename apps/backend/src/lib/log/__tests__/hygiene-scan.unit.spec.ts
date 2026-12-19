import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

/**
 * B182-02: static hygiene scans over src/.
 * 1. A 5xx answer never carries a stack, raw exception text or internal id:
 *    its message is a string literal (or a code derived from our own coded
 *    error) and it never reads e.message, e.stack or ids.
 * 2. A log call never interpolates email, phone, address, card or
 *    secret-like values (use formatLog, which redacts by key and value).
 */
const SRC = join(__dirname, "..", "..", "..")

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) {
      return n === "__tests__" || n === "node_modules" ? [] : files(p)
    }
    return n.endsWith(".ts") && !/\.(spec|test)\.ts$/.test(n) ? [p] : []
  })
}

function balanced(src: string, from: number): string {
  let depth = 1
  let i = from
  while (i < src.length && depth > 0) {
    if (src[i] === "(") depth++
    else if (src[i] === ")") depth--
    i++
  }
  return src.slice(from, i - 1)
}

const ALL = files(SRC).map((f) => ({
  rel: relative(SRC, f),
  src: readFileSync(f, "utf8"),
}))

describe("5xx responses leak nothing internal", () => {
  const calls: { where: string; arg: string }[] = []
  for (const { rel, src } of ALL) {
    const re = /\.status\((5\d\d)\)\s*\.json\(/g
    for (let m; (m = re.exec(src));) {
      calls.push({ where: `${rel} ${m[1]}`, arg: balanced(src, re.lastIndex) })
    }
  }

  it("finds the 5xx answers (guards against the scan going blind)", () => {
    expect(calls.length).toBeGreaterThan(10)
  })

  it("no 5xx body reads a stack, exception text, SQL or internal id", () => {
    const leaky = calls.filter((c) =>
      /\b(stack|\w+\.message|String\(\w+\)|detail|sql|query|\w+\.id|_id)\b/i.test(
        c.arg
      )
    )
    expect(leaky.map((c) => `${c.where} ${c.arg}`)).toEqual([])
  })

  it("5xx messages are string literals", () => {
    // Known-safe: suppliers/shared.ts derives `code` only after it matched
    // /^[a-z_]{1,64}$/, so the fallback message is a short snake_case code.
    // hooks/email-events answers `{ code: "<literal>" }` only (no message).
    const bad = calls.filter(
      (c) =>
        !/message:\s*"[^"$]*"/.test(c.arg) &&
        !/UNAVAILABLE/.test(c.arg) &&
        !/message:\s*code \?\? "[^"$]*"/.test(c.arg) &&
        // a body that is only a literal snake_case code carries no data
        !/^\{\s*code:\s*"[a-z_]{1,64}"\s*\}$/.test(c.arg.trim())
    )
    expect(bad.map((c) => `${c.where} ${c.arg}`)).toEqual([])
  })
})

describe("log calls never interpolate personal data or secrets", () => {
  const SENSITIVE =
    /\b(e?mail|phone|tel|mobile|address|street|postcode|zip|card|iban|secret|token|password|passwd|authorization|cookie|api_?key|first_?name|last_?name|recipient)\b/i
  const LOG =
    /\b(?:logger|log|console|deps\.logger)\.(?:info|warn|error|debug|log)\(/g

  it("finds the log calls (guards against the scan going blind)", () => {
    const n = ALL.reduce((a, f) => a + (f.src.match(LOG)?.length ?? 0), 0)
    expect(n).toBeGreaterThan(50)
  })

  it("no template or concatenation in a log call names a sensitive value", () => {
    const hits: string[] = []
    for (const { rel, src } of ALL) {
      if (rel.startsWith("scripts/")) continue // dev CLI output, not runtime logs
      for (let m; (m = LOG.exec(src));) {
        const arg = balanced(src, LOG.lastIndex)
        const exprs = [...arg.matchAll(/\$\{([^}]*)\}/g)].map((x) => x[1])
        // `"..." + expr` concatenation
        for (const c of arg.matchAll(/["`]\s*\+\s*([\w.?()[\]]+)/g)) {
          exprs.push(c[1])
        }
        for (const e of exprs) {
          if (SENSITIVE.test(e)) hits.push(`${rel}: ${e}`)
        }
      }
    }
    expect(hits).toEqual([])
  })

  it("the scan itself catches a violation", () => {
    const sample = "logger.info(`sent to ${order.email}`)"
    const arg = balanced(sample, sample.indexOf("(") + 1)
    expect(/\$\{([^}]*)\}/.exec(arg)?.[1]).toMatch(SENSITIVE)
  })
})
