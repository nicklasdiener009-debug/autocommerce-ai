/**
 * Domain errors of the supplier order module (contract 2.1): a stable
 * snake_case `code`, the HTTP status a route answers with, and a message
 * without secrets or personal data.
 */
export class SupplierOrderModuleError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409 | 423,
    message: string = code
  ) {
    super(message)
    this.name = "SupplierOrderModuleError"
  }
}
