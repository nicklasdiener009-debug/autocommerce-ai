import type { Metadata } from "next"
import Link from "next/link"
import { Suspense } from "react"
import { CartNoticeMessage, CartTotals } from "@/components/CartContents"
import { CheckoutForm } from "@/components/CheckoutForm"
import { LegalLinks } from "@/components/LegalLinks"
import { ForgetStaleCart } from "@/components/ForgetStaleCart"
import { LoadingState, StatusMessage } from "@/components/StatusMessage"
import type { Locale } from "@/i18n/config"
import { getDictionary } from "@/i18n"
import { loadCart, type CartPageData } from "@/lib/cart-page"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { formatMoney, shownCents } from "@/lib/money"
import { pageLocale } from "@/lib/page-locale"
import styles from "./checkout.module.css"

export async function generateMetadata(): Promise<Metadata> {
  return { title: getDictionary(await pageLocale()).meta.checkoutTitle }
}

async function Checkout({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale)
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
  if (!data.cart || data.cart.lines.length === 0) {
    return (
      <>
        {data.stale ? <ForgetStaleCart /> : null}
        <CartNoticeMessage notice={data.stale ? "reset" : null} dict={dict} />
        <div data-testid="checkout-empty">
          <p>{dict.checkout.emptyCart}</p>
          <Link href={`/${locale}`} className="button">
            {dict.cart.continueShopping}
          </Link>
        </div>
      </>
    )
  }
  const cart = data.cart
  return (
    <div className={styles.layout}>
      <CheckoutForm
        locale={locale}
        text={dict.checkout}
        shownTotalCents={shownCents(
          cart.total?.amount,
          cart.total?.currencyCode
        )}
      />
      <aside
        className={styles.summary}
        aria-labelledby="checkout-summary-heading"
      >
        <h2 id="checkout-summary-heading">{dict.checkout.summary}</h2>
        <ul className={styles.lines}>
          {cart.lines.map((line) => (
            <li key={line.id}>
              <span>
                {line.quantity} × {line.title}
                {line.variantTitle ? ` · ${line.variantTitle}` : ""}
              </span>
              <span>
                {line.lineTotal
                  ? formatMoney(
                      line.lineTotal.amount,
                      line.lineTotal.currencyCode,
                      locale
                    )
                  : "–"}
              </span>
            </li>
          ))}
        </ul>
        <CartTotals cart={cart} dict={dict} locale={locale} />
        <p className={styles.note}>{dict.cart.inclVatNote}</p>
        <Link href={`/${locale}/cart`}>{dict.payment.backToCart}</Link>
      </aside>
    </div>
  )
}

export default async function CheckoutPage() {
  const locale = await pageLocale()
  const dict = getDictionary(locale)
  return (
    <>
      <h1>{dict.checkout.title}</h1>
      <p>{dict.checkout.intro}</p>
      <p>{dict.legal.checkoutNote}</p>
      <LegalLinks
        locale={locale}
        dict={dict}
        slugs={["terms", "withdrawal", "privacy", "shipping"]}
        label={dict.legal.navLabel}
        testId="checkout-legal"
      />
      <Suspense fallback={<LoadingState label={dict.states.loading} />}>
        <Checkout locale={locale} />
      </Suspense>
    </>
  )
}
