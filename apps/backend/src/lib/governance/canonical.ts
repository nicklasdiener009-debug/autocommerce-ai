import { createHash } from "node:crypto"
import { GovernanceError } from "./errors"

/**
 * Canonical JSON (commerce-operations.md 6.3): object keys sorted by UTF-16
 * code unit, no whitespace, numbers only as safe integers. Floats, NaN,
 * infinities, `undefined`, functions, symbols, bigints, dates and other
 * non-plain objects are rejected, so two requests that mean the same thing
 * always produce the same bytes and a hash cannot be steered by formatting.
 */
const MAX_DEPTH = 32

const invalid = (why: string) =>
  new GovernanceError("invalid_params", 400, `params: ${why}`)

function encode(value: unknown, depth: number, seen: Set<object>): string {
  if (depth > MAX_DEPTH) throw invalid("nested too deeply")
  if (value === null) return "null"
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false"
    case "string":
      return JSON.stringify(value)
    case "number":
      if (!Number.isSafeInteger(value)) {
        throw invalid("numbers must be safe integers")
      }
      // -0 and 0 are the same integer.
      return String(value === 0 ? 0 : value)
    case "object":
      break
    default:
      throw invalid(`unsupported value of type ${typeof value}`)
  }
  const obj = value as object
  if (seen.has(obj)) throw invalid("circular structure")
  seen.add(obj)
  try {
    if (Array.isArray(obj)) {
      const parts: string[] = []
      for (let i = 0; i < obj.length; i++) {
        if (!(i in obj) || obj[i] === undefined) {
          throw invalid("arrays must not contain undefined or holes")
        }
        parts.push(encode(obj[i], depth + 1, seen))
      }
      return `[${parts.join(",")}]`
    }
    const proto = Object.getPrototypeOf(obj)
    if (proto !== Object.prototype && proto !== null) {
      throw invalid("only plain objects are allowed")
    }
    if (Object.getOwnPropertySymbols(obj).length) {
      throw invalid("symbol keys are not allowed")
    }
    const keys = Object.keys(obj).sort()
    const parts: string[] = []
    for (const key of keys) {
      const inner = (obj as Record<string, unknown>)[key]
      if (inner === undefined) throw invalid(`"${key}" is undefined`)
      parts.push(`${JSON.stringify(key)}:${encode(inner, depth + 1, seen)}`)
    }
    return `{${parts.join(",")}}`
  } finally {
    seen.delete(obj)
  }
}

export function canonicalJson(value: unknown): string {
  return encode(value, 0, new Set())
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

export type ParamsHashInput = {
  action: string
  store_id: string | null
  resource: { type: string; id: string }
  amount_minor?: number | null
  currency?: string | null
  params: Record<string, unknown>
}

/**
 * The approval binding (6.3): sha256 of the canonical JSON of exactly
 * {action, store_id, resource, amount_minor, currency, params}. Absent
 * amount and currency are hashed as null, so "absent" is one value.
 */
export function paramsHash(input: ParamsHashInput): string {
  return sha256Hex(
    canonicalJson({
      action: input.action,
      store_id: input.store_id ?? null,
      resource: { type: input.resource.type, id: input.resource.id },
      amount_minor: input.amount_minor ?? null,
      currency: input.currency ?? null,
      params: input.params,
    })
  )
}
