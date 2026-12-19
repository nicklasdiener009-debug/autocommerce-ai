import type { Metadata } from "next"
import Link from "next/link"
import { connection } from "next/server"
import { Suspense } from "react"
import { LoadingState, StatusMessage } from "@/components/StatusMessage"
import { getDictionary } from "@/i18n"
import type { Locale } from "@/i18n/config"
import { faqDoc } from "@/lib/faq"
import { readSeller } from "@/lib/legal-content/seller"
import { pageLocale } from "@/lib/page-locale"

export async function generateMetadata(): Promise<Metadata> {
  return { title: getDictionary(await pageLocale()).faq.title }
}

// Seller values come from the running server's environment (request time).
async function FaqBody({ locale }: { locale: Locale }) {
  await connection()
  const dict = getDictionary(locale)
  const seller = readSeller()
  const doc = faqDoc(locale, seller)
  return (
    <div data-testid="faq-body">
      {seller.incomplete ? (
        <StatusMessage tone="warning" testId="faq-draft-note">
          <p>{dict.legal.sellerIncompleteNote}</p>
        </StatusMessage>
      ) : null}
      {doc.sections.map((section) => (
        <section key={section.heading}>
          <h2>{section.heading}</h2>
          {section.paragraphs.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
        </section>
      ))}
    </div>
  )
}

export default async function FaqPage() {
  const locale = await pageLocale()
  const dict = getDictionary(locale)
  return (
    <>
      <h1>{dict.faq.title}</h1>
      <Suspense fallback={<LoadingState label={dict.states.loading} />}>
        <FaqBody locale={locale} />
      </Suspense>
      <p>
        <Link href={`/${locale}`}>{dict.legal.pageBack}</Link>
      </p>
    </>
  )
}
