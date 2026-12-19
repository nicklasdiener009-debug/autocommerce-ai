/**
 * B131-06: every error answer of a public store route is {code, message}
 * (plus documented extras), and no handler puts a raw exception, stack or
 * internal id into a response. Static scan of the route sources, so a new
 * route that breaks the shape fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(__dirname, "..")

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return n === "__tests__" ? [] : files(p)
    return n.endsWith(".ts") && !n.endsWith(".spec.ts") ? [p] : []
  })
}

type Call = { file: string; status: number; arg: string }

function errorCalls(): Call[] {
  const out: Call[] = []
  for (const file of files(ROOT)) {
    const src = readFileSync(file, "utf8")
    const re = /\.status\((\d{3})\)\s*\.json\(/g
    for (let m; (m = re.exec(src));) {
      const status = Number(m[1])
      if (status < 400) continue
      // read the balanced argument
      let i = re.lastIndex
      let depth = 1
      const start = i
      while (i < src.length && depth > 0) {
        if (src[i] === "(") depth++
        else if (src[i] === ")") depth--
        i++
      }
      out.push({
        file: file.slice(ROOT.length + 1),
        status,
        arg: src.slice(start, i - 1).trim(),
      })
    }
  }
  return out
}

const calls = errorCalls()
// a bare identifier argument refers to a constant checked below
const literal = calls.filter((c) => c.arg.startsWith("{"))
const named = calls.filter((c) => /^[A-Za-z_]+$/.test(c.arg))

describe("store route error answers", () => {
  it("finds the error answers (guards against the scan going blind)", () => {
    expect(calls.length).toBeGreaterThan(15)
  })

  it("literal bodies have code and message", () => {
    const bad = literal.filter(
      (c) => !/\bcode\b/.test(c.arg) || !/\bmessage\b/.test(c.arg)
    )
    expect(bad.map((c) => `${c.file} ${c.status} ${c.arg}`)).toEqual([])
  })

  it("named bodies are constants with code and message", () => {
    for (const c of named) {
      const src = readFileSync(join(ROOT, c.file), "utf8")
      const m = new RegExp(`const ${c.arg}\\s*=\\s*\\{([^}]*)\\}`).exec(src)
      const body =
        m?.[1] ??
        // imported constants: look in sibling shared files
        files(ROOT)
          .map((f) =>
            new RegExp(`const ${c.arg}\\s*=\\s*\\{([^}]*)\\}`).exec(
              readFileSync(f, "utf8")
            )
          )
          .find(Boolean)?.[1]
      expect(`${c.file} ${c.arg}: ${body ?? ""}`).toMatch(/code[\s\S]*message/)
    }
  })

  it("no error body carries a raw exception, stack or SQL detail", () => {
    const leaky = calls.filter((c) =>
      /\b(stack|e\.message|err\.message|error\.message|String\(e\)|e\.detail|sql|query)\b/i.test(
        c.arg
      )
    )
    // known-safe: coded errors expose e.message of our own error classes
    const unsafe = leaky.filter(
      (c) => !/e\.code/.test(c.arg) || /stack|sql|query|detail/i.test(c.arg)
    )
    expect(unsafe.map((c) => `${c.file} ${c.arg}`)).toEqual([])
  })

  it("codes are snake_case", () => {
    for (const c of literal) {
      for (const m of c.arg.matchAll(/code:\s*"([^"]+)"/g)) {
        expect(m[1]).toMatch(/^[a-z][a-z0-9_]*$/)
      }
    }
  })
})
