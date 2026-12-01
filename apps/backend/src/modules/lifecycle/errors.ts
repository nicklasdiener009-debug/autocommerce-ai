/**
 * Domain errors of the lifecycle module (product-lifecycle.md section 9):
 * a stable snake_case `code`, the HTTP status the admin routes answer with,
 * and a message without secrets or personal data.
 */
export class LifecycleError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409 | 423,
    message: string
  ) {
    super(message)
    this.name = "LifecycleError"
  }
}

export const gateNotMet = (message: string) =>
  new LifecycleError("gate_not_met", 409, message)
