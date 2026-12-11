/**
 * Domain errors of launch and publication (product-lifecycle.md section 9):
 * a stable snake_case `code`, the HTTP status the admin routes answer with,
 * a message without secrets or personal data, and optional JSON details
 * (readiness results, ineligibility reasons).
 */
export class LaunchError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409 | 423 | 503,
    message: string,
    readonly details: Record<string, unknown> | null = null
  ) {
    super(message)
    this.name = "LaunchError"
  }
}

export const conflict = (
  code: string,
  message: string,
  details: Record<string, unknown> | null = null
) => new LaunchError(code, 409, message, details)

export const notFound = (what: string) =>
  new LaunchError(
    `${what}_not_found`,
    404,
    `${what.replace(/_/g, " ")} not found`
  )

export const busy = () =>
  new LaunchError(
    "publication_busy",
    423,
    "another publication of this product is in progress"
  )

export const lockUnavailable = () =>
  new LaunchError(
    "lock_unavailable",
    503,
    "the publication lock could not be taken"
  )
