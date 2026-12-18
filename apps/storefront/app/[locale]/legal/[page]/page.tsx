import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { connection } from "next/server"
import { Suspense } from "react"
import { LoadingState, StatusMessage } from "@/components/StatusMessage"
import { getDictionary } from "@/i18n"
import type { Locale } from "@/i18n/config"
import {
  isLegalPage,
  legalDoc,
  legalPages,
  legalTitle,
  type LegalPage,
} from "@/lib/legal"
import { readSeller } from "@/lib/legal-content/seller"
import { pageLocale } from "@/lib/page-locale"

export function generateStaticParams() {
  return legalPages.map((page) => ({ page }))
}

export async function generateMetadata({
  params,
}: PageProps<"/[locale]/legal/[page]">): Promise<Metadata> {
  const { page } = await params
  if (!isLegalPage(page)) return {}
  return { title: legalTitle(getDictionary(await pageLocale()), page) }
}

// Seller identity comes from the environment of the running server (request
// time), so the text is not baked in at build time.
async function LegalBody({
  locale,
  page,
}: {
  locale: Locale
  page: LegalPage
}) {
  await connection()
  const dict = getDictionary(locale)
  const seller = readSeller()
  const doc = legalDoc(locale, page, seller)
  return (
    <div data-testid="legal-body">
      <StatusMessage tone="warning" testId="legal-draft-note">
        <p>{dict.legal.draftNote}</p>
        {seller.incomplete ? <p>{dict.legal.sellerIncompleteNote}</p> : null}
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
    </div>
  )
}

export default async function LegalPage({
  params,
}: PageProps<"/[locale]/legal/[page]">) {
  const { page } = await params
  if (!isLegalPage(page)) notFound()
  const locale = await pageLocale()
  const dict = getDictionary(locale)
  return (
    <>
      <h1>{legalTitle(dict, page)}</h1>
      <Suspense fallback={<LoadingState label={dict.states.loading} />}>
        <LegalBody locale={locale} page={page} />
      </Suspense>
      <p>
        <Link href={`/${locale}`}>{dict.legal.pageBack}</Link>
      </p>
    </>
  )
}
