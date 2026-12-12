/**
 * Domain errors of the store_launch module (product-lifecycle.md section 9):
 * a stable snake_case `code`, the HTTP status the admin routes answer with,
 * and a message without secrets or personal data.
 */
export class StoreLaunchError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409 | 423,
    message: string
  ) {
    super(message)
    this.name = "StoreLaunchError"
  }
}

export const invalidRequest = (message: string) =>
  new StoreLaunchError("invalid_request", 400, message)

export const storeNotFound = () =>
  new StoreLaunchError("store_not_found", 404, "store not found")

/** 409: the store's Medusa setup breaks a section 7.2 rule. */
export const storeMisconfigured = (problems: readonly string[]) =>
  new StoreLaunchError(
    "store_misconfigured",
    409,
    `store setup is not valid: ${problems.join(", ")}`
  )

export const writeForbidden = () =>
  new StoreLaunchError(
    "write_forbidden",
    403,
    "store_launch rows are written only through the store_launch service"
  )

/** 409: a compare-and-set price write found another amount (AG-012-02d). */
export const priceChanged = () =>
  new StoreLaunchError(
    "price_changed_since_proposal",
    409,
    "the store price is no longer the expected amount"
  )
