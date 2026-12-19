import { ConnectorError } from "../contract"

/**
 * Minimal, safe XML reader for supplier feeds (B148-02). No dependency (stack
 * rule D-010/D-011): a small parser for the subset feeds use (elements,
 * attributes, text, CDATA, comments, the XML declaration, namespace
 * prefixes kept as part of the name).
 *
 * Safety: any DOCTYPE or ENTITY declaration is refused (no XXE, no entity
 * expansion bombs); only the five predefined entities and numeric character
 * references are decoded; depth, element count and name length are capped;
 * prototype-related names never become keys. Anything malformed fails the
 * whole feed with `parse_error`, like a broken CSV.
 *
 * Tree shape (read with the dot paths of MappingConfig.fields): an element
 * with only text becomes its trimmed text; otherwise an object with
 * attributes as `@name`, child elements by name (repeated names become an
 * array, in document order) and non-blank text as `#text`. An empty
 * element is "".
 */

export const XML_MAX_DEPTH = 32
export const XML_MAX_ELEMENTS = 2_000_000
const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"])
const NAME = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}/
const ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
}

export type XmlNode = string | { [k: string]: XmlValue }
export type XmlValue = XmlNode | XmlNode[]

type Frame = {
  name: string
  attrs: Record<string, string>
  children: [string, XmlNode][]
  text: string
}

function fail(msg: string): never {
  throw new ConnectorError("parse_error", `XML is malformed: ${msg}`)
}

function decode(raw: string): string {
  if (/&(?![A-Za-z]{2,4};|#\d{1,7};|#[xX][0-9A-Fa-f]{1,6};)/.test(raw))
    fail("bare & or malformed reference")
  return raw.replace(/&([^;]{1,9});/g, (_m, ref: string) => {
    if (ref[0] === "#") {
      const hex = ref[1] === "x" || ref[1] === "X"
      const digits = hex ? ref.slice(2) : ref.slice(1)
      if (!(hex ? /^[0-9A-Fa-f]{1,6}$/ : /^\d{1,7}$/).test(digits))
        fail("bad character reference")
      const cp = parseInt(digits, hex ? 16 : 10)
      if (
        cp === 0 ||
        cp > 0x10ffff ||
        (cp >= 0xd800 && cp <= 0xdfff) ||
        (cp < 0x20 && ![0x9, 0xa, 0xd].includes(cp))
      )
        fail("bad character reference")
      return String.fromCodePoint(cp)
    }
    const v = ENTITIES[ref]
    if (v === undefined) fail("unknown entity")
    return v
  })
}

function finish(f: Frame): XmlNode {
  const text = f.text.trim()
  if (!f.children.length && !Object.keys(f.attrs).length) return text
  const out: { [k: string]: XmlValue } = Object.create(null)
  for (const [k, v] of Object.entries(f.attrs)) out[`@${k}`] = v
  for (const [k, v] of f.children) {
    const prev = out[k]
    if (prev === undefined) out[k] = v
    else if (Array.isArray(prev)) prev.push(v)
    else out[k] = [prev as XmlNode, v]
  }
  if (text) out["#text"] = text
  return out
}

/** Parses a feed document; returns `{ [rootName]: tree }`. */
export function parseXml(input: string): { [k: string]: XmlNode } {
  const s = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  if (/<!DOCTYPE/i.test(s) || /<!ENTITY/i.test(s))
    fail("DOCTYPE and ENTITY declarations are not allowed")
  const stack: Frame[] = []
  let root: { [k: string]: XmlNode } | null = null
  let elements = 0
  let i = 0
  const n = s.length
  while (i < n) {
    const lt = s.indexOf("<", i)
    const textEnd = lt === -1 ? n : lt
    if (textEnd > i) {
      const t = s.slice(i, textEnd)
      if (stack.length) stack[stack.length - 1].text += decode(t)
      else if (t.trim()) fail("text outside the root element")
    }
    if (lt === -1) break
    i = lt
    if (s.startsWith("<!--", i)) {
      const end = s.indexOf("-->", i + 4)
      if (end === -1) fail("unclosed comment")
      i = end + 3
      continue
    }
    if (s.startsWith("<![CDATA[", i)) {
      const end = s.indexOf("]]>", i + 9)
      if (end === -1) fail("unclosed CDATA")
      if (!stack.length) fail("CDATA outside the root element")
      stack[stack.length - 1].text += s.slice(i + 9, end)
      i = end + 3
      continue
    }
    if (s.startsWith("<?", i)) {
      const end = s.indexOf("?>", i + 2)
      if (end === -1) fail("unclosed processing instruction")
      i = end + 2
      continue
    }
    if (s.startsWith("<!", i)) fail("declarations are not allowed")
    if (s[i + 1] === "/") {
      const m = NAME.exec(s.slice(i + 2, i + 2 + 129))
      if (!m) fail("bad closing tag")
      const close = s.indexOf(">", i)
      if (close === -1 || s.slice(i + 2 + m[0].length, close).trim())
        fail("bad closing tag")
      const top = stack.pop()
      if (!top || top.name !== m[0]) fail(`mismatched </${m[0].slice(0, 40)}>`)
      const node = finish(top)
      if (stack.length) {
        if (!FORBIDDEN.has(top.name))
          stack[stack.length - 1].children.push([top.name, node])
      } else {
        if (root) fail("more than one root element")
        root = Object.create(null) as { [k: string]: XmlNode }
        root[top.name] = node
      }
      i = close + 1
      continue
    }
    // start tag
    const m = NAME.exec(s.slice(i + 1, i + 1 + 129))
    if (!m) fail("bad tag name")
    if (root && !stack.length) fail("more than one root element")
    if (++elements > XML_MAX_ELEMENTS) fail("too many elements")
    if (stack.length >= XML_MAX_DEPTH) fail("nested too deep")
    const name = m[0]
    let j = i + 1 + name.length
    const attrs: Record<string, string> = Object.create(null)
    let selfClose = false
    for (;;) {
      while (j < n && /\s/.test(s[j])) j++
      if (j >= n) fail("unclosed tag")
      if (s[j] === ">") {
        j++
        break
      }
      if (s[j] === "/" && s[j + 1] === ">") {
        selfClose = true
        j += 2
        break
      }
      const a = NAME.exec(s.slice(j, j + 128))
      if (!a) fail("bad attribute")
      j += a[0].length
      while (j < n && /\s/.test(s[j])) j++
      if (s[j] !== "=") fail("attribute without value")
      j++
      while (j < n && /\s/.test(s[j])) j++
      const q = s[j]
      if (q !== '"' && q !== "'") fail("unquoted attribute")
      const end = s.indexOf(q, j + 1)
      if (end === -1) fail("unclosed attribute")
      const raw = s.slice(j + 1, end)
      if (raw.includes("<")) fail("< in attribute")
      if (a[0] in attrs) fail("duplicate attribute")
      if (!FORBIDDEN.has(a[0])) attrs[a[0]] = decode(raw)
      j = end + 1
    }
    const frame: Frame = { name, attrs, children: [], text: "" }
    if (selfClose) {
      const node = finish(frame)
      if (stack.length) {
        if (!FORBIDDEN.has(name))
          stack[stack.length - 1].children.push([name, node])
      } else {
        root = Object.create(null) as { [k: string]: XmlNode }
        root[name] = node
      }
    } else stack.push(frame)
    i = j
  }
  if (stack.length)
    fail(`unclosed <${stack[stack.length - 1].name.slice(0, 40)}>`)
  if (!root) fail("no root element")
  return root
}
