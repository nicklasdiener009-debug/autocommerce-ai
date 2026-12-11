/**
 * Errors of the measurement reads, with the HTTP status a route answers
 * with and a message without personal data.
 */
export class MeasurementReadError extends Error {
  constructor(
    readonly code: "period_too_large",
    readonly status: 422,
    message: string
  ) {
    super(message)
    this.name = "MeasurementReadError"
  }
}

/** Most order lines one measurement reads; above it nothing is returned. */
export const MAX_ORDER_LINES = 10_000

export const periodTooLarge = () =>
  new MeasurementReadError(
    "period_too_large",
    422,
    `the period has more than ${MAX_ORDER_LINES} order lines; choose a shorter period`
  )
