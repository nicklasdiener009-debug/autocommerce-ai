/**
 * In-process outbox for MAIL_TRANSPORT=memory (tests only; the provider
 * refuses it outside NODE_ENV=test). Lets tests read what would have been
 * sent and inject transport failures.
 */
export type OutboxMessage = {
  to: string
  from: string
  subject: string
  text: string
  html: string
  template: string
  messageId: string
  headers?: Record<string, string>
}

// Kept on globalThis so a test and the Medusa-loaded provider share it even
// if the module is loaded twice (jest and Medusa use separate loaders).
const state: { outbox: OutboxMessage[]; failures: string[] } = ((
  globalThis as any
).__acMemoryOutbox ??= { outbox: [], failures: [] })

export const memoryOutbox: OutboxMessage[] = state.outbox

/** The next `n` sends fail with `code` (e.g. ECONNREFUSED or smtp_5xx). */
export function failNextSends(n: number, code = "ECONNREFUSED") {
  state.failures.length = 0
  state.failures.push(...Array.from({ length: n }, () => code))
}

export function takeInjectedFailure(): string | undefined {
  return state.failures.shift()
}

export function resetOutbox() {
  state.outbox.length = 0
  state.failures.length = 0
}
