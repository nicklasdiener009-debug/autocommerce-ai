"use client"
import { usePathname, useSearchParams } from "next/navigation"
import type { Locale } from "@/i18n/config"
import styles from "./LocaleSwitcher.module.css"

export interface LocaleOption {
  locale: Locale
  /** Name of the language in that language, e.g. "Deutsch". */
  label: string
  /** Accessible name in the current language, e.g. "Wissel naar Deutsch". */
  ariaLabel: string
}

/**
 * Posts to /switch-market, which keeps the current path (and query), moves
 * the cart to the new market's region and answers with a full page load.
 * Works without JavaScript.
 */
export function LocaleSwitcher({
  current,
  groupLabel,
  currentLabel,
  options,
}: {
  current: Locale
  groupLabel: string
  currentLabel: string
  options: LocaleOption[]
}) {
  const pathname = usePathname()
  const search = useSearchParams().toString()
  const path = search ? `${pathname}?${search}` : pathname
  return (
    <form
      method="post"
      action="/switch-market"
      className={styles.switcher}
      aria-label={groupLabel}
    >
      <input type="hidden" name="path" value={path} />
      <span className={styles.current} lang={current}>
        {currentLabel}
      </span>
      {options.map((option) => (
        <button
          key={option.locale}
          type="submit"
          name="to"
          value={option.locale}
          lang={option.locale}
          aria-label={option.ariaLabel}
          className={styles.option}
          data-testid={`locale-switch-${option.locale}`}
        >
          {option.label}
        </button>
      ))}
    </form>
  )
}
