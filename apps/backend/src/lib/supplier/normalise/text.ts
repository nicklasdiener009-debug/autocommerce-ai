import { NormaliseError } from "./errors"

/**
 * Text normalisation (supplier-pipeline.md section 6.1). Pure and
 * deterministic: equal input gives equal output, and normalising an output
 * again changes nothing (n(n(x)) = n(x)). Nothing is invented, translated or
 * summarised; HTML is reduced to plain text and never stored as HTML.
 */

/** Length limits of catalogue-import.md section 3 (UTF-16 code units, as zod counts). */
export const TEXT_LIMITS = {
  title: 200,
  subtitle: 200,
  description: 5000,
  option: 100,
  attribute: 500,
  /** Bound for `original` values kept in provenance and attributes. */
  original: 500,
} as const

/** Raw text beyond this is refused (`too_long`) before any processing. */
export const MAX_RAW_TEXT = 200_000
/** Markup nested deeper than this (e.g. `&amp;amp;amp;…`) is refused. */
const MAX_PASSES = 16

// Characters removed everywhere: C0/C1 controls except \t and \n, zero-width
// characters, BOM, and bidirectional controls ("trojan source" text).
const REMOVED = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F​-‏‪-‮⁠-⁤⁦-⁩؜﻿]/g
const SPACES = /[\t   -   　]/g
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

// `<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)` as a scanner: the regex
// rescanned to the end for every opening without a later `>`, quadratic on
// a hostile feed (B137-02). Same matches, same " " replacement.
const SCRIPT_STYLE_OPEN = /<(script|style)\b/gi
const SCRIPT_CLOSE = /<\/script\s*>/gi
const STYLE_CLOSE = /<\/style\s*>/gi

export function stripScriptStyle(s: string): string {
  SCRIPT_STYLE_OPEN.lastIndex = 0
  let out = ""
  let last = 0
  let m: RegExpExecArray | null
  while ((m = SCRIPT_STYLE_OPEN.exec(s))) {
    const gt = s.indexOf(">", m.index + m[0].length)
    // No `>` after this opening: none after any later one either.
    if (gt < 0) break
    const close = m[1].toLowerCase() === "script" ? SCRIPT_CLOSE : STYLE_CLOSE
    close.lastIndex = gt + 1
    const c = close.exec(s)
    const end = c ? c.index + c[0].length : s.length
    out += s.slice(last, m.index) + " "
    last = end
    SCRIPT_STYLE_OPEN.lastIndex = end
    if (end >= s.length) break
  }
  return last === 0 && out === "" ? s : out + s.slice(last)
}
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g
const DECLARATION = /<[!?][^<>]*>/g
const TAG = /<\/?([A-Za-z][A-Za-z0-9-]*)(?:\s[^<>]*)?\/?>/g
const ENTITY =
  /&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/g
const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
])
const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bdquo: "„",
  laquo: "«",
  raquo: "»",
  euro: "€",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  times: "×",
  middot: "·",
  bull: "•",
  sup2: "²",
  sup3: "³",
  frac12: "½",
  micro: "µ",
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  Auml: "Ä",
  Ouml: "Ö",
  Uuml: "Ü",
  szlig: "ß",
  eacute: "é",
  egrave: "è",
  euml: "ë",
  iuml: "ï",
  Eacute: "É",
  ccedil: "ç",
  aacute: "á",
  oacute: "ó",
  uacute: "ú",
  iacute: "í",
}

/** Filters a decoded character exactly like raw text (no smuggled controls). */
function decodedChar(cp: number): string {
  if (cp === 0x09 || cp === 0x0a || cp === 0x0d) return " "
  // U+FFFD is refused in raw text, so it is never produced either (AG8-03).
  if (
    cp <= 0 ||
    cp > 0x10ffff ||
    (cp >= 0xd800 && cp <= 0xdfff) ||
    cp === 0xfffd
  )
    return ""
  return String.fromCodePoint(cp).normalize("NFC").replace(REMOVED, "")
}

function decodeEntity(match: string, body: string): string {
  if (body[0] === "#") {
    const cp =
      body[1] === "x" || body[1] === "X"
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10)
    return decodedChar(cp)
  }
  return Object.prototype.hasOwnProperty.call(NAMED, body) ? NAMED[body] : match
}

function stripOnce(s: string): string {
  return stripScriptStyle(s)
    .replace(COMMENT, " ")
    .replace(DECLARATION, " ")
    .replace(TAG, (_m, name: string) =>
      BLOCK_TAGS.has(name.toLowerCase()) ? "\n" : " "
    )
    .replace(ENTITY, decodeEntity)
}

/**
 * HTML fragment to plain text: `<script>`/`<style>` content removed, tags
 * removed (block tags become newlines), entities decoded. Repeated until
 * nothing changes, so the result contains no tags or decodable entities.
 * Whitespace is left to `normaliseText`.
 */
export function stripHtml(input: string): string {
  let s = input
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = stripOnce(s)
    if (next === s) return s
    s = next
  }
  if (stripOnce(s) === s) return s
  throw new NormaliseError("invalid_encoding", "markup nested too deeply")
}

export type TextOptions = {
  /** Keep line breaks (descriptions); otherwise everything is one line. */
  multiline?: boolean
  /** Cut longer text at a word boundary (warning `truncated`). */
  max?: number
}

export type TextResult = {
  /** Undefined when nothing is left after normalisation (= absent). */
  value: string | undefined
  warnings: string[]
  /** True when the value differs from the input. */
  changed: boolean
  original_length: number
}

/** Cuts at or before `max` UTF-16 units, preferring the last whitespace. */
function truncate(s: string, max: number): string {
  let cut = max
  const code = s.charCodeAt(cut - 1)
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1
  const window = s.slice(Math.max(0, cut - 80), cut + 1)
  const ws = Math.max(window.lastIndexOf(" "), window.lastIndexOf("\n"))
  if (ws > 0) cut = Math.max(0, cut - 80) + ws
  return s.slice(0, cut)
}

function collapse(s: string, multiline: boolean): string {
  s = s.replace(SPACES, " ")
  if (!multiline) return s.replace(/\n/g, " ").replace(/ {2,}/g, " ").trim()
  return s
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\n+$/g, "")
}

export function normaliseText(
  input: string,
  opts: TextOptions = {}
): TextResult {
  if (typeof input !== "string")
    throw new NormaliseError("schema_invalid", "text expected")
  if (input.length > MAX_RAW_TEXT)
    throw new NormaliseError("too_long", "text exceeds the raw input limit")
  if (LONE_SURROGATE.test(input) || input.includes("�"))
    throw new NormaliseError("invalid_encoding", "text is not valid Unicode")
  const multiline = !!opts.multiline
  const warnings: string[] = []

  let s = input.replace(/\r\n?/g, "\n").replace(REMOVED, "").normalize("NFC")
  s = stripHtml(s)
  s = collapse(s, multiline)
  if (opts.max !== undefined && s.length > opts.max) {
    warnings.push("truncated")
    do {
      s = collapse(truncate(s, opts.max).normalize("NFC"), multiline)
    } while (s.length > opts.max)
  }
  return {
    value: s === "" ? undefined : s,
    warnings,
    changed: s !== input,
    original_length: input.length,
  }
}

/** Bounded copy of an original value for provenance (never the whole input). */
export function boundedOriginal(s: string): string {
  const max = TEXT_LIMITS.original
  if (s.length <= max) return s
  const code = s.charCodeAt(max - 1)
  return s.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max)
}
