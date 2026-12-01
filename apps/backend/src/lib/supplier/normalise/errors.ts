import type { QuarantineCode } from "../contract"

/**
 * A value that cannot be normalised without guessing. Carries a contract
 * quarantine code; the message is short and never repeats the input value.
 */
export class NormaliseError extends Error {
  readonly code: QuarantineCode
  constructor(code: QuarantineCode, message: string) {
    super(message)
    this.name = "NormaliseError"
    this.code = code
  }
}

export type Outcome<T> =
  | { ok: true; value: T; warnings: string[] }
  | { ok: false; code: QuarantineCode; message: string }

/** Runs a throwing normaliser and returns an Outcome instead. */
export function attempt<T>(fn: () => T, warnings: string[] = []): Outcome<T> {
  try {
    return { ok: true, value: fn(), warnings }
  } catch (e) {
    if (e instanceof NormaliseError)
      return { ok: false, code: e.code, message: e.message }
    throw e
  }
}
