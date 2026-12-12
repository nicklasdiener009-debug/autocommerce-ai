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

async function OrderStatus({
  locale,
  params,
}: {
  locale: Locale
  params: PageProps<"/[locale]/order/[ref]">["params"]
}) {
  const { ref } = await params
  const data = await loadOrderStatus(ref)
  return (
    <OrderStatusSection
      locale={locale}
      dict={getDictionary(locale)}
      data={data}
      showOrderLink={false}
    />
  )
}

/** Bookmarkable order page; needs the token cookie from this browser. */
export default async function OrderPage({
  params,
}: PageProps<"/[locale]/order/[ref]">) {
  const locale = await pageLocale()
  const dict = getDictionary(locale)
  return (
    <Suspense fallback={<LoadingState label={dict.states.loading} />}>
      <OrderStatus locale={locale} params={params} />
    </Suspense>
  )
}
