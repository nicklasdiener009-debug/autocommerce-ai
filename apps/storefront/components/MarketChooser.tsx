import { locales, type Locale } from "@/i18n/config"
import { dictionaries } from "@/i18n"
import { purchasableLocales } from "@/lib/shipping"
import styles from "./MarketChooser.module.css"

const offered = purchasableLocales(locales)

export function MarketChooser({ suggested }: { suggested: Locale | null }) {
  const ordered =
    suggested && offered.includes(suggested)
      ? [suggested, ...offered.filter((locale) => locale !== suggested)]
      : [...offered]
  return (
    <div className={styles.chooser} data-testid="market-chooser">
      <p className={styles.banner} role="note">
        {locales.map((locale) => (
          <span key={locale} lang={locale} className={styles.bannerLine}>
            {dictionaries[locale].banner.text}
          </span>
        ))}
      </p>
      <h1 className={styles.heading}>
        {locales.map((locale, index) => (
          <span key={locale} lang={locale}>
            {index > 0 ? " · " : null}
            {dictionaries[locale].chooser.title}
          </span>
        ))}
      </h1>
      <ul className={styles.options}>
        {ordered.map((locale) => {
          const dict = dictionaries[locale]
          return (
            <li key={locale} lang={locale} className={styles.option}>
              <form method="post" action="/switch-market">
                <input type="hidden" name="path" value="/" />
                <h2 className={styles.market}>{dict.chooser.market}</h2>
                <p className={styles.intro}>{dict.chooser.intro}</p>
                {suggested === locale ? (
                  <p
                    className={styles.suggested}
                    data-testid="suggested-market"
                  >
                    {dict.chooser.suggested}
                  </p>
                ) : null}
                <button
                  type="submit"
                  name="to"
                  value={locale}
                  className="button"
                  data-testid={`market-link-${locale}`}
                >
                  {dict.chooser.enter}
                </button>
              </form>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
