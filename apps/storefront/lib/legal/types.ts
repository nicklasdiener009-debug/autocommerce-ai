export const LEGAL_SLUGS = [
  "imprint",
  "terms",
  "privacy",
  "withdrawal",
  "shipping",
  "cookies",
] as const
export type LegalSlug = (typeof LEGAL_SLUGS)[number]

export function isLegalSlug(value: unknown): value is LegalSlug {
  return (
    typeof value === "string" &&
    (LEGAL_SLUGS as readonly string[]).includes(value)
  )
}

export type LegalSection = {
  heading: string
  paragraphs: string[]
  /** Optional list, rendered after the paragraphs. */
  items?: string[]
}

export type LegalDoc = { sections: LegalSection[] }
