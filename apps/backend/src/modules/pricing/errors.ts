/**
 * Domain errors of the pricing module and its workflows: a stable
 * snake_case `code`, the HTTP status the admin routes answer with, a message
 * without personal data, and optional structured details.
 */
export class PricingError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409 | 423,
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message)
    this.name = "PricingError"
  }
}

export const notFound = (what: string) =>
  new PricingError("not_found", 404, `${what} not found`)

export const invalidRequest = (message: string) =>
  new PricingError("invalid_request", 400, message)

export const writeForbidden = () =>
  new PricingError(
    "write_forbidden",
    403,
    "pricing rows are written only through the pricing service methods"
  )
