import { BackendUnavailableError, storeFetch } from "./medusa/client"

// Double opt-in confirmation (AG-013-04). The link in the mail carries the
// store, the pseudonymous subject key and the token. The backend answers every
// failed link with the same 400 (SEC-0915-21), so "expired" and "invalid"
// cannot be told apart here and are one state. Nothing about the address or
// the consent state is ever shown.

export type ConfirmParams = { store: string; subject: string; token: string }

export type ConfirmState =
  "success" | "invalid" | "rate_limited" | "unavailable"

export const CONFIRM_STATES: readonly ConfirmState[] = [
  "success",
  "invalid",
  "rate_limited",
  "unavailable",
]

const STORE = /^[A-Za-z0-9_-]{1,128}$/
const SUBJECT = /^msub_[0-9a-f]{64}$/

function single(value: string | string[] | undefined): string | null {
  return typeof value === "string" ? value : null
}

/** Shape check only (same limits as the backend route); null if malformed. */
export function readConfirmParams(
  query: Record<string, string | string[] | undefined>
): ConfirmParams | null {
  const store = single(query.store)
  const subject = single(query.subject)
  const token = single(query.token)
  if (!store || !STORE.test(store)) return null
  if (!subject || !SUBJECT.test(subject)) return null
  if (!token || token.length < 16 || token.length > 200) return null
  return { store, subject, token }
}

export function readConfirmState(value: unknown): ConfirmState | null {
  return typeof value === "string" &&
    (CONFIRM_STATES as readonly string[]).includes(value)
    ? (value as ConfirmState)
    : null
}

export async function confirmNewsletter(
  params: ConfirmParams
): Promise<ConfirmState> {
  try {
    const res = await storeFetch("/store/ac/marketing/consent/confirm", {
      method: "POST",
      body: {
        store_id: params.store,
        subject_key: params.subject,
        token: params.token,
      },
    })
    if (res.ok) return "success"
    return res.status === 429 ? "rate_limited" : "invalid"
  } catch (error) {
    if (error instanceof BackendUnavailableError) return "unavailable"
    throw error
  }
}
