import type { Metadata } from "next"
import { Suspense } from "react"
import { OrderStatusSection } from "@/components/OrderStatusSection"
import { LoadingState } from "@/components/StatusMessage"
import type { Locale } from "@/i18n/config"
import { getDictionary } from "@/i18n"
import { loadOrderStatus } from "@/lib/order-page"
import { pageLocale } from "@/lib/page-locale"
import { privateRobots } from "@/lib/seo"

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: getDictionary(await pageLocale()).meta.orderTitle,
    robots: privateRobots,
  }
}

async function ReturnStatus({
  locale,
  searchParams,
}: {
  locale: Locale
  searchParams: PageProps<"/[locale]/checkout/return">["searchParams"]
}) {
  const { ref } = await searchParams
  const data = await loadOrderStatus(ref)
  return (
    <OrderStatusSection
      locale={locale}
      dict={getDictionary(locale)}
      data={data}
      showOrderLink
    />
  )
}

/** Stripe success URL. Shows only what the backend status route reports. */
export default async function CheckoutReturnPage({
  searchParams,
}: PageProps<"/[locale]/checkout/return">) {
  const locale = await pageLocale()
  const dict = getDictionary(locale)
  return (
    <Suspense fallback={<LoadingState label={dict.states.loading} />}>
      <ReturnStatus locale={locale} searchParams={searchParams} />
    </Suspense>
  )
}
