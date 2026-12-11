/**
 * Domain error of the governance package (commerce-operations.md 2.1): a
 * stable snake_case `code`, the HTTP status a route answers with and a
 * message without secrets or personal data.
 */
export class GovernanceError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409,
    message: string
  ) {
    super(message)
    this.name = "GovernanceError"
  }
}
