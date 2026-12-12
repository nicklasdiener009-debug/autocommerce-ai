import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { Suspense } from "react"
import { CartLink } from "@/components/CartLink"
import {
  CartLinkView,
  DemoBanner,
  SiteFooter,
  SiteHeader,
} from "@/components/Shell"
import { isLocale, localeTag, locales } from "@/i18n/config"
import { getDictionary } from "@/i18n"
import { robotsFor, siteUrl } from "@/lib/seo"
import "../globals.css"

export function generateStaticParams() {
  return locales.map((locale) => ({ locale }))
}

export async function generateMetadata({
  params,
}: LayoutProps<"/[locale]">): Promise<Metadata> {
  const { locale } = await params
  if (!isLocale(locale)) return {}
  const dict = getDictionary(locale)
  return {
    title: {
      default: dict.meta.homeTitle,
      template: `%s · ${dict.meta.siteName}`,
    },
    description: dict.meta.homeDescription,
    robots: robotsFor(),
    ...(siteUrl() ? { metadataBase: new URL(siteUrl()!) } : {}),
  }
}

export default async function LocaleLayout({
  children,
  params,
}: LayoutProps<"/[locale]">) {
  const { locale } = await params
  if (!isLocale(locale)) notFound()
  const dict = getDictionary(locale)
  return (
    <html lang={localeTag[locale]}>
      <body>
        <a href="#main" className="skip-link">
          {dict.nav.skipToContent}
        </a>
        <DemoBanner text={dict.banner.text} />
        <SiteHeader
          locale={locale}
          dict={dict}
          cartLink={
            <Suspense
              fallback={
                <CartLinkView locale={locale} dict={dict} count={null} />
              }
            >
              <CartLink locale={locale} dict={dict} />
            </Suspense>
          }
        />
        <main id="main" tabIndex={-1}>
          {children}
        </main>
        <SiteFooter dict={dict} />
      </body>
    </html>
  )
}
