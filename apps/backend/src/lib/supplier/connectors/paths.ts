/**
 * Field-path reading for supplier data (dot notation, optional `$.` prefix,
 * numeric segments index arrays). Own properties only, and prototype-related
 * segments never resolve, so a hostile record cannot reach Object.prototype.
 */
const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"])

export function splitPath(path: string): string[] {
  return path
    .replace(/^\$\.?/, "")
    .split(".")
    .filter((s) => s !== "")
}

export function getPath(root: unknown, path: string): unknown {
  let node: unknown = root
  for (const seg of splitPath(path)) {
    if (FORBIDDEN.has(seg)) return undefined
    if (Array.isArray(node)) {
      if (!/^\d{1,6}$/.test(seg)) return undefined
      node = node[Number(seg)]
    } else if (node !== null && typeof node === "object") {
      if (!Object.prototype.hasOwnProperty.call(node, seg)) return undefined
      node = (node as Record<string, unknown>)[seg]
    } else {
      return undefined
    }
  }
  return node
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}
