import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

/** B142-03: tiny source scanner shared by the code-guard specs (no AST, on purpose: greppable rules). */
export const SRC = join(__dirname, "..", "..")

export function listTs(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (
        name === "__tests__" ||
        name === "node_modules" ||
        name === "migrations"
      )
        continue
      listTs(p, out)
    } else if (/\.tsx?$/.test(name) && !/\.(spec|test)\.tsx?$/.test(name))
      out.push(p)
  }
  return out
}

export const rel = (p: string) => relative(SRC, p).split("\\").join("/")

/** Replaces comments with spaces (same length, same line numbers). Strings stay. */
export function stripComments(src: string): string {
  let out = ""
  let i = 0
  let quote: string | null = null
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (quote) {
      out += c
      if (c === "\\") {
        out += src[i + 1] ?? ""
        i += 2
        continue
      }
      if (c === quote) quote = null
      i++
      continue
    }
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") {
        out += " "
        i++
      }
      continue
    }
    if (c === "/" && n === "*") {
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " "
        i++
      }
      out += "  "
      i += 2
      continue
    }
    if (c === '"' || c === "'" || c === "`") quote = c
    out += c
    i++
  }
  return out
}

export const lineOf = (src: string, index: number) =>
  src.slice(0, index).split("\n").length

/** The text of the call whose "(" is at `open` (balanced, strings ignored). */
export function callText(src: string, open: number): string {
  let depth = 0
  let quote: string | null = null
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === "\\") i++
      else if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'" || c === "`") quote = c
    else if (c === "(") depth++
    else if (c === ")" && --depth === 0) return src.slice(open, i + 1)
  }
  return src.slice(open)
}
