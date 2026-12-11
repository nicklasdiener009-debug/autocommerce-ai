/**
 * Domain errors of the product validation module (product-lifecycle.md
 * section 9): a stable snake_case `code`, the HTTP status a route answers
 * with (400 validation, 404 unknown ID, 409 conflict) and a message without
 * secrets or personal data.
 */
export class ProductValidationError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409,
    message: string
  ) {
    super(message)
    this.name = "ProductValidationError"
  }
}
