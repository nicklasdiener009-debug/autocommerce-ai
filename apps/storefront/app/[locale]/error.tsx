"use client"
import Link from "next/link"
import { useParams } from "next/navigation"
import { defaultLocale, isLocale } from "@/i18n/config"
import { getDictionary } from "@/i18n"

/** Unexpected errors. No error details are shown to the customer. */
export default function ErrorPage({
  unstable_retry: retry,
}: {
  error: unknown
  // Next 16.2+ passes `unstable_retry` (re-fetches and re-renders the segment).
  // The previous prop name `retry` never existed, so the button threw on click.
  unstable_retry: () => void
}) {
  const params = useParams<{ locale: string }>()
  const locale = isLocale(params?.locale) ? params.locale : defaultLocale
  const dict = getDictionary(locale)
  return (
    <section role="alert" data-testid="error-page">
      <h1>{dict.error.title}</h1>
      <p>{dict.error.text}</p>
      <p style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
        <button type="button" className="button" onClick={() => retry()}>
          {dict.error.retry}
        </button>
        <Link href={`/${locale}`} className="button button-secondary">
          {dict.error.backHome}
        </Link>
      </p>
    </section>
  )
}
