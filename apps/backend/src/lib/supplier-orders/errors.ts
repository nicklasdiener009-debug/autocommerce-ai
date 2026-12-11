/**
 * Connector error (commerce-operations.md 4.3, frozen v1). The `outcome` is
 * what the caller may safely conclude about the supplier's side:
 * - definitely_not_sent: the request never left; safe to retry.
 * - maybe_sent: the supplier may have the order (timeout or reset after send).
 * - rejected: the supplier answered no.
 * - invalid_response: the answer did not match the schema; for create it is
 *   treated as maybe_sent.
 */
export type SupplierOrderErrorOutcome =
  | "definitely_not_sent"
  | "maybe_sent"
  | "rejected"
  | "invalid_response"

export class SupplierOrderError extends Error {
  constructor(
    readonly code: string,
    readonly outcome: SupplierOrderErrorOutcome,
    readonly retryable: boolean,
    message?: string
  ) {
    super(message ?? code)
    this.name = "SupplierOrderError"
  }
}

export const capabilityUnsupported = (capability: string) =>
  new SupplierOrderError(
    "capability_unsupported",
    "definitely_not_sent",
    false,
    `connector does not support ${capability}`
  )

export function isSupplierOrderError(e: unknown): e is SupplierOrderError {
  return e instanceof SupplierOrderError
}
