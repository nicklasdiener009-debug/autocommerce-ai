/**
 * Domain errors of the support module (contract 2.1): a stable snake_case
 * `code`, the HTTP status a route answers with and a message without
 * personal data.
 */
export class SupportError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409,
    message: string
  ) {
    super(message)
    this.name = "SupportError"
  }
}
