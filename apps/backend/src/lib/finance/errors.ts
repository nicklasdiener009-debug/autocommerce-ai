/**
 * Coded errors of the finance ledger and its rules (product-lifecycle.md
 * section 9 convention): stable snake_case `code`, the HTTP status a route
 * answers with, and a message without personal data.
 */
export class FinanceError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409,
    message: string
  ) {
    super(message)
    this.name = "FinanceError"
  }
}

export const bad = (code: string, message: string) =>
  new FinanceError(code, 400, message)
