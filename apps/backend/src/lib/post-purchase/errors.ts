/**
 * Coded errors of the post-purchase package (risk, returns, refunds), in the
 * product-lifecycle.md section 9 convention: stable snake_case `code`, the
 * HTTP status a route answers with, and a message without personal data.
 */
export class PostPurchaseError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409,
    message: string,
    readonly details?: Record<string, unknown>
  ) {
    super(message)
    this.name = "PostPurchaseError"
  }
}

export const invalid = (message: string) =>
  new PostPurchaseError("invalid_request", 400, message)
