/**
 * Error body rules for API contract tests (B147-05): every error body is
 * exactly {code, message}; code is snake_case; the message carries no stack
 * frame, file path or internal record id.
 */
export function errorShapeProblems(body: unknown): string[] {
  const out: string[] = []
  if (!body || typeof body !== "object" || Array.isArray(body))
    return ["body is not an object"]
  const keys = Object.keys(body).sort()
  if (keys.join(",") !== "code,message")
    out.push(`keys are ${keys.join(",")}, expected code,message`)
  const { code, message } = body as { code?: unknown; message?: unknown }
  if (typeof code !== "string" || !/^[a-z][a-z0-9_]{1,63}$/.test(code))
    out.push(`code ${String(code)} is not snake_case`)
  if (typeof message !== "string") out.push("message is not a string")
  else {
    if (
      /\n\s+at |\.(?:ts|js|tsx):\d+|node_modules|\/home\/|\/app\//.test(message)
    )
      out.push("message looks like a stack or path")
    if (
      /\b(?:cart|ord|order|pay|payc|sc|store|user|msub)_[0-9A-Za-z]{16,}/.test(
        message
      )
    )
      out.push("message holds an internal id")
  }
  return out
}
