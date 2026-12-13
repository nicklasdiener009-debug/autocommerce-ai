import { ConnectorError, type HttpResponse } from "../contract"

/**
 * Bounded JSON parsing for supplier responses and feeds (section 5.1): the
 * nesting depth is checked on the raw text before JSON.parse runs, so a
 * hostile document cannot exhaust the stack. Keys like `__proto__` stay
 * plain own properties (JSON.parse never touches prototypes); readers must
 * still use own-property access (see connectors/paths.ts).
 */
export const MAX_JSON_DEPTH = 32

export function jsonDepth(text: string): number {
  let depth = 0
  let max = 0
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (inString) {
      if (c === 0x5c /* \ */) i++
      else if (c === 0x22 /* " */) inString = false
      continue
    }
    if (c === 0x22) inString = true
    else if (c === 0x7b /* { */ || c === 0x5b /* [ */) {
      depth++
      if (depth > max) max = depth
    } else if (c === 0x7d || c === 0x5d) depth--
  }
  return max
}

export function parseJsonSafe(
  text: string,
  errorCode: "invalid_response" | "parse_error" = "invalid_response",
  maxDepth = MAX_JSON_DEPTH
): unknown {
  if (jsonDepth(text) > maxDepth) {
    throw new ConnectorError(
      errorCode,
      `JSON is nested deeper than ${maxDepth} levels`
    )
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new ConnectorError(errorCode, "body is not valid JSON")
  }
}

/** Checks the response media type (parameters such as charset ignored). */
export function expectContentType(
  res: HttpResponse,
  kind: "json" | "csv" | "xml"
): void {
  const type = (res.headers["content-type"] ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase()
  const ok =
    kind === "json"
      ? type === "application/json" ||
        /^application\/[a-z0-9.+-]+\+json$/.test(type)
      : kind === "xml"
        ? type === "application/xml" ||
          type === "text/xml" ||
          /^application\/[a-z0-9.+-]+\+xml$/.test(type)
        : type === "text/csv" ||
          type === "application/csv" ||
          type === "text/plain"
  if (!ok) {
    throw new ConnectorError(
      "invalid_response",
      `unexpected content type for ${kind}`,
      { status: res.status }
    )
  }
}
