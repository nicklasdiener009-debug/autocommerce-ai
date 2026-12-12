import { StoreRegistryError } from "./errors"

/**
 * Localisation status per store, product and locale (brief deliverable 5).
 * `machine_draft` text is never published automatically: only a signed-in
 * admin user moves a locale to `reviewed`, and only for the exact draft
 * (content hash) they reviewed. A new draft resets `reviewed`.
 */
export const LOCALISATION_STATUSES = [
  "missing",
  "machine_draft",
  "reviewed",
] as const
export type LocalisationStatus = (typeof LOCALISATION_STATUSES)[number]

export type LocalisationActor = {
  type: "admin" | "system" | "agent"
  id: string
}

export type LocalisationRow = {
  product_id: string
  locale: string
  status: LocalisationStatus
  content_hash: string | null
}

export type LocalisationChange = {
  status: LocalisationStatus
  /** sha-256 hex of the text; required for machine_draft and reviewed. */
  content_hash?: string | null
}

const HASH = /^[0-9a-f]{64}$/

/**
 * The row after a change, or a 403/409. `current` is null when the locale
 * has no row yet (which reads as `missing`).
 */
export function applyLocalisationChange(
  current: LocalisationRow | null,
  change: LocalisationChange,
  actor: LocalisationActor
): { status: LocalisationStatus; content_hash: string | null } {
  const hash = change.content_hash ?? null
  switch (change.status) {
    case "missing":
      return { status: "missing", content_hash: null }
    case "machine_draft":
      if (!hash || !HASH.test(hash))
        throw new StoreRegistryError(
          "invalid_request",
          400,
          "content_hash is required for a draft"
        )
      return { status: "machine_draft", content_hash: hash }
    case "reviewed":
      if (actor.type !== "admin")
        throw new StoreRegistryError(
          "forbidden",
          403,
          "only a signed-in admin user can mark text reviewed"
        )
      if (!hash || !HASH.test(hash))
        throw new StoreRegistryError(
          "invalid_request",
          400,
          "content_hash is required for a review"
        )
      if (
        !current ||
        current.status === "missing" ||
        current.content_hash === null
      )
        throw new StoreRegistryError(
          "nothing_to_review",
          409,
          "there is no text for this locale"
        )
      if (current.content_hash !== hash)
        throw new StoreRegistryError(
          "review_stale",
          409,
          "the text changed since it was reviewed"
        )
      return { status: "reviewed", content_hash: hash }
  }
}

export type LocalisationGate = {
  publishable: boolean
  locales: { locale: string; status: LocalisationStatus }[]
  blocking: { locale: string; status: LocalisationStatus }[]
}

/**
 * Whether a product's text may be published in a store: every required
 * locale must be `reviewed`. A locale without a row is `missing`.
 */
export function localisationGate(
  rows: readonly LocalisationRow[],
  required_locales: readonly string[]
): LocalisationGate {
  const locales = required_locales.map((locale) => ({
    locale,
    status:
      rows.find((r) => r.locale === locale)?.status ?? ("missing" as const),
  }))
  const blocking = locales.filter((l) => l.status !== "reviewed")
  return {
    publishable: blocking.length === 0 && locales.length > 0,
    locales,
    blocking,
  }
}
