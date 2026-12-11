import { SMALL_NUMBER_RULES } from "../types"
import { invalid } from "./amounts"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * An order is settled when it was captured at least `settle_days` × 24 h
 * before `now` (contract 8.1).
 *
 * @throws MedusaError (INVALID_DATA) when `captured_at` or `now` is not a time.
 */
export function isSettled(captured_at: string, now: Date): boolean {
  const captured_ms = Date.parse(captured_at)
  if (Number.isNaN(captured_ms))
    throw invalid("captured_at must be an ISO time")
  const now_ms = now.getTime()
  if (Number.isNaN(now_ms)) throw invalid("now must be a valid time")
  return now_ms - captured_ms >= SMALL_NUMBER_RULES.settle_days * DAY_MS
}
