/**
 * Domain errors of the marketing_ops module (contract 2.1): a stable
 * snake_case `code`, the HTTP status a route answers with and a message
 * without personal data.
 */
export class MarketingOpsError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409,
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
