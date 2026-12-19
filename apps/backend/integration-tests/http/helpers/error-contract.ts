/**
 * API error contract (B169-06). Every error answer (status >= 400) is a JSON
 * object with a string `message` and a stable string `code` (ours) or `type`
 * (Medusa's own), and never carries a stack trace, SQL, a file path or a
 * driver error. Two answers belong to the Medusa framework and run before
 * any project middleware, so they cannot be reshaped: the admin 401
 * `{message: "Unauthorized"}` and the unknown-route 404 (plain Express
 * text "Cannot METHOD path"). Both are allowed here but still leak-scanned.
 * `errorContractProblems` returns the problems found (empty when
 * the answer is clean); `assertErrorContract` fails a test on any.
 */

/** Text that must never reach a client. */
export const LEAK_PATTERNS: [string, RegExp][] = [
  ["stack frame", /\bat\s+[\w$.<>\s]+\(?[^\s)]*\.(?:ts|js|mjs|cjs):\d+/],
  [
    "file path",
    /(?:\/home\/|\/Users\/|\/app\/|\/usr\/|\/var\/|\/tmp\/|node_modules|[A-Za-z]:\\)/,
  ],
  ["source file", /\.(?:ts|tsx|mjs|cjs):\d+|\bsrc\/[\w/.-]+\.(?:ts|js)\b/],
  [
    "sql",
    /\b(?:select\s.+\sfrom|insert\s+into|update\s+\S+\s+set|delete\s+from)\b/i,
  ],
  [
    "database error",
    /\b(?:SQLSTATE|violates\s+(?:foreign|unique|not-null|check)|duplicate key value|relation\s+"|column\s+"|syntax error at or near|pg_catalog|knex|mikro-?orm|ECONNREFUSED)\b/i,
  ],
  [
    "stack key",
    /"(?:stack|stackTrace|trace|sql|query|detail|hint|where|routine)"\s*:/,
  ],
  [
    "error class",
    /\b(?:TypeError|ReferenceError|RangeError|SyntaxError|UnhandledPromise)\b/,
  ],
]

export type ErrorAnswer = { status: number; data: unknown }

export function errorContractProblems(
  label: string,
  res: ErrorAnswer
): string[] {
  const out: string[] = []
  const raw =
    typeof res.data === "string" ? res.data : JSON.stringify(res.data ?? null)
  // JSON escapes quotes; scan the readable text.
  const text = raw.replace(/\\"/g, '"').replace(/\\\\/g, "\\")
  for (const [name, re] of LEAK_PATTERNS) {
    if (re.test(text)) out.push(`${label}: ${res.status} leaks ${name}`)
  }
  const framework =
    (res.status === 401 &&
      JSON.stringify(res.data) ===
        JSON.stringify({ message: "Unauthorized" })) ||
    (res.status === 404 &&
      typeof res.data === "string" &&
      /^<!DOCTYPE html>[\s\S]*Cannot [A-Z]+ \S+/.test(res.data)) ||
    (res.status === 404 &&
      typeof res.data === "string" &&
      /^Cannot [A-Z]+ \S+$/.test(res.data.trim()))
  if (res.status >= 400 && !framework) {
    const d = res.data as Record<string, unknown> | null
    if (!d || typeof d !== "object" || Array.isArray(d)) {
      out.push(`${label}: ${res.status} body is not a JSON object`)
    } else {
      if (typeof d.message !== "string") {
        out.push(`${label}: ${res.status} has no string message`)
      }
      if (typeof d.code !== "string" && typeof d.type !== "string") {
        out.push(`${label}: ${res.status} has no code or type`)
      }
    }
  }
  return out
}

export function assertErrorContract(label: string, res: ErrorAnswer) {
  const problems = errorContractProblems(label, res)
  if (problems.length) throw new Error(problems.join("\n"))
}
