import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { getDictionary } from "@/i18n"
import { isLegalPage, legalCopy, legalPages } from "@/lib/legal"
import { pageLocale } from "@/lib/page-locale"

export function generateStaticParams() {
  return legalPages.map((page) => ({ page }))
}

export async function generateMetadata({
  params,
}: PageProps<"/[locale]/legal/[page]">): Promise<Metadata> {
  const { page } = await params
  if (!isLegalPage(page)) return {}
  return { title: legalCopy(getDictionary(await pageLocale()), page).title }
}

export default async function LegalPage({
  params,
}: PageProps<"/[locale]/legal/[page]">) {
  const { page } = await params
  if (!isLegalPage(page)) notFound()
  const locale = await pageLocale()
  const dict = getDictionary(locale)
  const { title, body } = legalCopy(dict, page)
  return (
    <>
      <h1>{title}</h1>
      <p data-testid="legal-body">{body}</p>
      <p>
        <Link href={`/${locale}`}>{dict.legal.pageBack}</Link>
      </p>
    </>
  )
}
