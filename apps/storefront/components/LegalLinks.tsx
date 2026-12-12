import Link from "next/link"
import type { Locale } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import { LEGAL_SLUGS, legalPath } from "@/lib/legal"
import styles from "./Shell.module.css"

/** Links to the legal pages; `slugs` narrows the list (checkout shows three). */
export function LegalLinks({
  locale,
  dict,
  slugs = LEGAL_SLUGS,
  label,
  testId,
}: {
  locale: Locale
  dict: Dictionary
  slugs?: readonly (typeof LEGAL_SLUGS)[number][]
  label: string
  testId: string
}) {
  return (
    <nav aria-label={label} data-testid={testId}>
      <ul className={styles.legalList}>
        {slugs.map((slug) => (
          <li key={slug}>
            <Link href={legalPath(locale, slug)}>
              {dict.legal.titles[slug]}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
