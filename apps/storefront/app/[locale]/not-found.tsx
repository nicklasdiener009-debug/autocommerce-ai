import Link from "next/link"
import { locale as rootLocale } from "next/root-params"
import { defaultLocale, isLocale } from "@/i18n/config"
import { getDictionary } from "@/i18n"

export default async function NotFound() {
  const value = await rootLocale()
  const locale = isLocale(value) ? value : defaultLocale
  const dict = getDictionary(locale)
  return (
    <section data-testid="not-found">
      <h1>{dict.notFound.title}</h1>
      <p>{dict.notFound.text}</p>
      <Link href={`/${locale}`} className="button">
        {dict.notFound.backHome}
      </Link>
    </section>
  )
}
