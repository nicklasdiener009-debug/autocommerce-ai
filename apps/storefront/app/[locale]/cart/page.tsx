import type { Metadata } from "next"
import { Suspense } from "react"
import { CartContents } from "@/components/CartContents"
import { ForgetStaleCart } from "@/components/ForgetStaleCart"
import { LoadingState, StatusMessage } from "@/components/StatusMessage"
import type { Locale } from "@/i18n/config"
import { getDictionary } from "@/i18n"
import { removeLineAction, updateLineAction } from "@/lib/actions"
import { loadCart, type CartPageData } from "@/lib/cart-page"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { pageLocale } from "@/lib/page-locale"
import { privateRobots } from "@/lib/seo"

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: getDictionary(await pageLocale()).meta.cartTitle,
    robots: privateRobots,
  }
}

async function Cart({
  locale,
  searchParams,
}: {
  locale: Locale
  searchParams: PageProps<"/[locale]/cart">["searchParams"]
}) {
  const dict = getDictionary(locale)
  const { error } = await searchParams
  let data: CartPageData
  try {
    data = await loadCart(locale)
  } catch (err) {
    if (!(err instanceof BackendUnavailableError)) throw err
    data = { kind: "unavailable" }
  }
  if (data.kind === "unavailable") {
    return (
      <StatusMessage tone="error" testId="backend-unavailable">
        <p>{dict.states.backendUnavailable}</p>
      </StatusMessage>
    )
  }
  return (
    <>
      {data.stale ? <ForgetStaleCart /> : null}
      <CartContents
        locale={locale}
        dict={dict}
        cart={data.cart}
        notice={
          data.stale
            ? "reset"
            : error === "update"
              ? "update_error"
              : error === "payment_pending"
                ? "payment_pending"
                : null
        }
        updateAction={updateLineAction}
        removeAction={removeLineAction}
      />
    </>
  )
}

export default async function CartPage({
  searchParams,
}: PageProps<"/[locale]/cart">) {
  const locale = await pageLocale()
  const dict = getDictionary(locale)
  return (
    <>
      <h1>{dict.cart.title}</h1>
      <Suspense fallback={<LoadingState label={dict.states.loading} />}>
        <Cart locale={locale} searchParams={searchParams} />
      </Suspense>
    </>
  )
}
