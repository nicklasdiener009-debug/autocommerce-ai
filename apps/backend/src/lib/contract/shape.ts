/**
 * Response shape for contract tests (B135-05): field names and JSON types
 * only, never values, so a snapshot cannot hold data and a new or removed
 * field shows up as a diff. Arrays are described by the sorted union of the
 * shapes of their items.
 */
export type Shape = string | { [k: string]: Shape } | Shape[]

export function shapeOf(v: unknown): Shape {
  if (v === null) return "null"
  if (Array.isArray(v)) {
    const items = [...new Set(v.map((x) => JSON.stringify(shapeOf(x))))].sort()
    return v.length === 0 ? ["empty"] : items.map((s) => JSON.parse(s) as Shape)
  }
  if (typeof v === "object") {
    const o: { [k: string]: Shape } = {}
    for (const k of Object.keys(v as object).sort())
      o[k] = shapeOf((v as Record<string, unknown>)[k])
    return o
  }
  return typeof v
}
