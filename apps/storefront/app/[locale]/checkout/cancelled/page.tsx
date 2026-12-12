import type { Metadata } from "next"
import Link from "next/link"
import { StatusMessage } from "@/components/StatusMessage"
import { getDictionary } from "@/i18n"
import { pageLocale } from "@/lib/page-locale"
import { privateRobots } from "@/lib/seo"

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: getDictionary(await pageLocale()).cancelled.title,
    robots: privateRobots,
  }
}

/** Stripe cancel URL: nothing was charged and the cart cookie is kept. */
export default async function CheckoutCancelledPage() {
  const locale = await pageLocale()
  const dict = getDictionary(locale)
  return (
    <section data-testid="checkout-cancelled">
      <h1>{dict.cancelled.title}</h1>
      <StatusMessage tone="info">
        <p>{dict.cancelled.text}</p>
      </StatusMessage>
      <Link
        href={`/${locale}/cart`}
        className="button"
        data-testid="back-to-cart"
      >
        {dict.cancelled.backToCart}
      </Link>
    </section>
  )
}
