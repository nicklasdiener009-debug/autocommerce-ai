/** Coded refusal of the order_ops module ({code, message} with an HTTP status, contract 2.1). */
export class OrderOpsError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409 | 423,
    message: string
  ) {
    super(message)
    this.name = "OrderOpsError"
  }
}
