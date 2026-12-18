/**
 * Domain errors of the commerce analytics module (product-lifecycle.md
 * section 9): a stable snake_case `code`, the HTTP status a route answers
 * with (400 validation, 403 forbidden, 404 unknown ID) and a message without
 * secrets or personal data.
 *
 * Codes: `invalid_data` (400), `report_contains_identifier` (400),
 * `write_forbidden` (403), `report_not_found` (404), and for order refunds
 * `idempotency_key_reused` and `refund_precondition_failed` (409).
 */
export class CommerceAnalyticsError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409,
    message: string
  ) {
    super(message)
    this.name = "CommerceAnalyticsError"
  }
}
