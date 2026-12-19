import type { Metadata } from "next"
import { ServicePage } from "@/components/ServicePage"
import { getDictionary } from "@/i18n"
import { pageLocale } from "@/lib/page-locale"

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: getDictionary(await pageLocale()).meta.withdrawTitle,
    robots: { index: false, follow: false },
  }
}

export default async function Page({
  searchParams,
}: PageProps<"/[locale]/service/withdraw">) {
  return (
    <ServicePage
      kind="withdraw"
      locale={await pageLocale()}
      searchParams={searchParams}
    />
  )
}
