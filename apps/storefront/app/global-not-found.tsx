import type { Metadata } from "next"
import { locales } from "@/i18n/config"
import { dictionaries } from "@/i18n"
import "./globals.css"

export const metadata: Metadata = {
  title: "404 · AutoCommerce Demo",
  robots: { index: false, follow: false },
}

/** Unmatched URLs (also unsupported locale prefixes): bilingual, no data. */
export default function GlobalNotFound() {
  return (
    <html lang="nl">
      <body>
        <main id="main" data-testid="not-found">
          {locales.map((locale) => {
            const dict = dictionaries[locale]
            return (
              <section
                key={locale}
                lang={locale}
                style={{ marginBottom: "2rem" }}
              >
                <h1>{dict.notFound.title}</h1>
                <p>{dict.notFound.text}</p>
                <a href={`/${locale}`} className="button">
                  {dict.notFound.backHome}
                </a>
              </section>
            )
          })}
        </main>
      </body>
    </html>
  )
}
