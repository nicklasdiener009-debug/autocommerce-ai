/**
 * Store registry errors (commerce-operations.md 2.1 shape `{code, message}`).
 * Routes map `status` to the HTTP status; messages never carry personal data.
 */
export class StoreRegistryError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409 | 423,
    message: string,
    readonly details?: Record<string, unknown>
  ) {
    super(message)
    this.name = "StoreRegistryError"
  }
}

export const invalidRequest = (message: string) =>
  new StoreRegistryError("invalid_request", 400, message)

export const storeNotFound = () =>
  new StoreRegistryError("store_not_found", 404, "store not found")
