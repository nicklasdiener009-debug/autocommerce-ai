import Link from "next/link"
import { Suspense, type ReactNode } from "react"
import { locales, type Locale } from "@/i18n/config"
import { dictionaries, fill } from "@/i18n"
import type { Dictionary } from "@/i18n/types"
import { legalHref } from "@/lib/legal"
import { LocaleSwitcher } from "./LocaleSwitcher"
import switcherStyles from "./LocaleSwitcher.module.css"
import { NewsletterForm } from "./NewsletterForm"
import styles from "./Shell.module.css"

export function DemoBanner({ text }: { text: string }) {
  return (
    <div className={styles.banner} role="note" data-testid="demo-banner">
      {text}
    </div>
  )
}

export function SiteHeader({
  locale,
  dict,
  cartLink,
  banner,
}: {
  locale: Locale
  dict: Dictionary
  cartLink: ReactNode
  /** Rendered inside the header landmark so no content sits outside one. */
  banner?: ReactNode
}) {
  return (
    <header className={styles.header}>
      {banner}
      <div className={styles.headerInner}>
        <Link href={`/${locale}`} className={styles.brand}>
          {dict.meta.siteName}
        </Link>
        <nav aria-label={dict.nav.primary} className={styles.nav}>
          <Link href={`/${locale}`} className={styles.navLink}>
            {dict.nav.home}
          </Link>
          {cartLink}
          <Suspense
            fallback={
              <div className={switcherStyles.switcher} aria-hidden inert>
                <span className={switcherStyles.current}>
                  {dict.nav.languageCurrent}
                </span>
                {locales
                  .filter((other) => other !== locale)
                  .map((other) => (
                    <span key={other} className={switcherStyles.option}>
                      {dictionaries[other].nav.ownLanguageName}
                    </span>
                  ))}
              </div>
            }
          >
            <LocaleSwitcher
              current={locale}
              groupLabel={dict.nav.language}
              currentLabel={dict.nav.languageCurrent}
              options={locales
                .filter((other) => other !== locale)
                .map((other) => ({
                  locale: other,
                  label: dictionaries[other].nav.ownLanguageName,
                  ariaLabel: fill(dict.nav.switchTo, {
                    language: dictionaries[other].nav.ownLanguageName,
                  }),
                }))}
            />
          </Suspense>
        </nav>
      </div>
    </header>
  )
}

export function CartLinkView({
  locale,
  dict,
  count,
}: {
  locale: Locale
  dict: Dictionary
  count: number | null
}) {
  return (
    <Link
      href={`/${locale}/cart`}
      className={styles.navLink}
      data-testid="cart-link"
    >
      {dict.nav.cart}
      {count && count > 0 ? (
        <span className={styles.count} data-testid="cart-count">
          {count}
        </span>
      ) : null}
    </Link>
  )
}

export function SiteFooter({
  dict,
  locale,
}: {
  dict: Dictionary
  locale: Locale
}) {
  return (
    <footer className={styles.footer}>
      <div className={styles.footerInner}>
        <p>{dict.footer.demoNote}</p>
        <p>{dict.footer.pricesNote}</p>
        <nav
          aria-label={dict.legal.checkoutLinksIntro}
          data-testid="footer-legal"
        >
          <Link href={legalHref(locale, "terms")}>{dict.legal.terms}</Link>{" "}
          <Link href={legalHref(locale, "privacy")}>{dict.legal.privacy}</Link>{" "}
          <Link href={legalHref(locale, "withdrawal")}>
            {dict.legal.withdrawal}
          </Link>{" "}
          <Link href={legalHref(locale, "shipping")}>
            {dict.legal.shipping}
          </Link>{" "}
          <Link href={legalHref(locale, "faq")}>{dict.legal.faq}</Link>{" "}
          <Link href={legalHref(locale, "returns")}>{dict.legal.returns}</Link>{" "}
          <Link href={legalHref(locale, "cookies")}>{dict.legal.cookies}</Link>{" "}
          <Link href={legalHref(locale, "imprint")}>{dict.legal.imprint}</Link>
        </nav>
        <nav aria-label={dict.footer.serviceNav} data-testid="footer-service">
          <ul className={styles.footerLinks}>
            <li>
              <Link href={`/${locale}/service/cancel`}>
                {dict.footer.cancelLink}
              </Link>
            </li>
            <li>
              <Link href={`/${locale}/service/return`}>
                {dict.footer.returnLink}
              </Link>
            </li>
            <li>
              <Link
                href={`/${locale}/service/return`}
                data-testid="footer-withdraw"
              >
                {dict.footer.withdrawLink}
              </Link>
            </li>
            <li>
              <Link href={`/${locale}/service/privacy`}>
                {dict.footer.privacyLink}
              </Link>
            </li>
          </ul>
        </nav>
        <NewsletterForm locale={locale} text={dict.newsletterSignup} />
      </div>
    </footer>
  )
}
