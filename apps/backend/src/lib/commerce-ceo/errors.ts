/**
 * Domain errors of the runtime commerce CEO (contract 2.1): a stable
 * snake_case `code`, the HTTP status a route answers with and a message
 * without personal data.
 */
export class CommerceCeoError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409 | 423,
    message: string
  ) {
    super(message)
    this.name = "CommerceCeoError"
  }
}

export const invalid = (message: string) =>
  new CommerceCeoError("invalid_request", 400, message)
export const notFound = (what: string) =>
  new CommerceCeoError(
    `${what}_not_found`,
    404,
    `${what.replace(/_/g, " ")} not found`
  )
