import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { connection } from "next/server"
import { Suspense } from "react"
import { LoadingState, StatusMessage } from "@/components/StatusMessage"
import { getDictionary } from "@/i18n"
import type { Locale } from "@/i18n/config"
import {
  LEGAL_SLUGS,
  isLegalSlug,
  legalDoc,
  readSeller,
  type LegalSlug,
} from "@/lib/legal"
import { pageLocale } from "@/lib/page-locale"

export function generateStaticParams() {
  return LEGAL_SLUGS.map((slug) => ({ slug }))
}

export async function generateMetadata({
  params,
}: PageProps<"/[locale]/legal/[slug]">): Promise<Metadata> {
  const { slug } = await params
  if (!isLegalSlug(slug)) return {}
  return { title: getDictionary(await pageLocale()).legal.titles[slug] }
}

// Seller identity comes from the environment of the running server, so the
// text is rendered per request, not baked in at build time.
async function LegalBody({
  locale,
  slug,
}: {
  locale: Locale
  slug: LegalSlug
}) {
  await connection()
  const dict = getDictionary(locale)
  const seller = readSeller()
  const doc = legalDoc(locale, slug, seller)
  return (
    <>
      <StatusMessage tone="warning" testId="legal-draft-note">
        <p>{dict.legal.draftNote}</p>
        {seller.incomplete ? <p>{dict.legal.placeholderNote}</p> : null}
      </StatusMessage>
      {doc.sections.map((section) => (
        <section key={section.heading}>
          <h2>{section.heading}</h2>
          {section.paragraphs.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
          {section.items ? (
            <ul>
              {section.items.map((text, i) => (
                <li key={i}>{text}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ))}
    </>
  )
}

export default async function LegalPage({
  params,
}: PageProps<"/[locale]/legal/[slug]">) {
  const locale = await pageLocale()
  const { slug } = await params
  if (!isLegalSlug(slug)) notFound()
  const dict = getDictionary(locale)
  return (
    <>
      <h1>{dict.legal.titles[slug]}</h1>
      <Suspense fallback={<LoadingState label={dict.states.loading} />}>
        <LegalBody locale={locale} slug={slug} />
      </Suspense>
    </>
  )
}
