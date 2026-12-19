/**
 * Domain errors of the marketing_ops module (contract 2.1): a stable
 * snake_case `code`, the HTTP status a route answers with and a message
 * without personal data.
 */
export class MarketingOpsError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 503,
    message: string
  ) {
    super(message)
    this.name = "MarketingOpsError"
  }
}

export const invalid = (message: string, code = "invalid_data") =>
  new MarketingOpsError(code, 400, message)
export const notFound = (what: string) =>
  new MarketingOpsError(`${what}_not_found`, 404, `${what} not found`)
export const conflict = (code: string, message: string) =>
  new MarketingOpsError(code, 409, message)
export const forbiddenWrite = () =>
  new MarketingOpsError(
    "write_forbidden",
    403,
    "marketing rows are written only through the marketing_ops service"
  )

export const selfApproval = () =>
  new MarketingOpsError(
    "self_approval_forbidden",
    403,
    "the author cannot approve their own work"
  )

export const hashKeyMissing = () =>
  new MarketingOpsError(
    "hash_key_missing",
    503,
    "MARKETING_CONSENT_HASH_KEY is not configured"
  )

/** SEC-0915-21: only the person, through the confirmation link, confirms a double opt-in. */
export const customerOnlyConfirm = () =>
  new MarketingOpsError(
    "confirmation_customer_only",
    403,
    "a double opt-in is confirmed only by the person through the confirmation link"
  )
