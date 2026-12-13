/**
 * Terms acceptance record (B138-03a). Starting checkout means the customer
 * accepted the store terms shown beside the pay button, so the server stamps
 * the version, time and market locale onto the cart metadata. Medusa copies
 * cart metadata to the order on completion, and the stock admin order page
 * shows order metadata, so no custom screen is needed. No PII: the order
 * already holds everything else.
 */
export const TERMS_METADATA_KEY = "ac_terms"

export type TermsRecord = {
  version: string
  accepted_at: string
  locale: string
}

/** Version label for the terms text; bump TERMS_VERSION when it changes. */
export function termsVersion(env: NodeJS.ProcessEnv): string {
  const v = env.TERMS_VERSION?.trim()
  return v && /^[A-Za-z0-9._-]{1,40}$/.test(v) ? v : "unversioned"
}

export function buildTermsRecord(
  env: NodeJS.ProcessEnv,
  locale: string,
  now: Date = new Date()
): TermsRecord {
  return {
    version: termsVersion(env),
    accepted_at: now.toISOString(),
    locale,
  }
}

/** Existing cart metadata kept; only the terms key is set or replaced. */
export function withTermsRecord(
  metadata: Record<string, unknown> | null | undefined,
  record: TermsRecord
): Record<string, unknown> {
  return { ...(metadata ?? {}), [TERMS_METADATA_KEY]: record }
}
