/**
 * Channel adapter errors (commerce-operations.md section 8.1, mirroring the
 * outcome model of section 4.3).
 *
 * `outcome` says what the caller may assume about the provider:
 * - `definitely_not_sent`: nothing reached the provider; safe to retry when `retryable`.
 * - `maybe_sent`: the request may have reached the provider (timeout or reset after
 *   it left). The campaign moves to `reconciliation_required` and is never sent again.
 * - `rejected`: the provider answered no.
 * - `invalid_response`: the answer did not match the schema. For a create this is
 *   treated as `maybe_sent`.
 */
export const CHANNEL_ERROR_OUTCOMES = [
  "definitely_not_sent",
  "maybe_sent",
  "rejected",
  "invalid_response",
] as const
export type ChannelErrorOutcome = (typeof CHANNEL_ERROR_OUTCOMES)[number]

export const CHANNEL_ERROR_CODES = [
  "capability_unsupported",
  "governance_denied",
  "approval_required",
  "authorization_mismatch",
  "invalid_request",
  "timeout_before_send",
  "timeout_after_send",
  "provider_rejected",
  "invalid_response",
  "not_found",
] as const
export type ChannelErrorCode = (typeof CHANNEL_ERROR_CODES)[number]

export class ChannelError extends Error {
  readonly code: ChannelErrorCode
  readonly outcome: ChannelErrorOutcome
  readonly retryable: boolean

  constructor(
    code: ChannelErrorCode,
    outcome: ChannelErrorOutcome,
    retryable: boolean,
    message?: string
  ) {
    super(message ?? code)
    this.name = "ChannelError"
    this.code = code
    this.outcome = outcome
    this.retryable = retryable
  }
}

export function isChannelError(err: unknown): err is ChannelError {
  return err instanceof ChannelError
}

/** Errors raised before anything left this process: the provider never saw the call. */
export function notSent(
  code: ChannelErrorCode,
  message?: string
): ChannelError {
  return new ChannelError(code, "definitely_not_sent", false, message)
}
