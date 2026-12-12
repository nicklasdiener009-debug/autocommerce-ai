import Link from "next/link"
import type { Locale } from "@/i18n/config"
import { localeTag } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import type { OrderState, OrderSummary } from "@/lib/medusa/types"
import { formatMoney } from "@/lib/money"
import type { PaymentView } from "@/lib/payment-state"
import { PendingPoller } from "./PendingPoller"
import { StatusMessage } from "./StatusMessage"
import styles from "./PaymentStatus.module.css"

function OrderConfirmation({
  locale,
  dict,
  order,
}: {
  locale: Locale
  dict: Dictionary
  order: OrderSummary
}) {
  const money = (amount: number) =>
    formatMoney(amount, order.currency_code, locale) ?? "–"
  const date = new Date(order.created_at)
  const name = [
    order.shipping_address.first_name,
    order.shipping_address.last_name,
  ]
    .filter(Boolean)
    .join(" ")
  const code = order.shipping_address.country_code?.toLowerCase()
  const country = code === "nl" || code === "de" ? dict.countries[code] : null
  return (
    <div className={styles.order} data-testid="order-confirmation">
      <dl className={styles.facts}>
        <div>
          <dt>{dict.payment.orderNumber}</dt>
          <dd data-testid="order-display-id">#{order.display_id}</dd>
        </div>
        <div>
          <dt>{dict.payment.orderDate}</dt>
          <dd>
            {Number.isNaN(date.getTime())
              ? "–"
              : new Intl.DateTimeFormat(localeTag[locale], {
                  dateStyle: "long",
                }).format(date)}
          </dd>
        </div>
        <div>
          <dt>{dict.payment.email}</dt>
          <dd>{order.email}</dd>
        </div>
        <div>
          <dt>{dict.payment.shipTo}</dt>
          <dd>
            {[name, order.shipping_address.city, country]
              .filter(Boolean)
              .join(", ")}
          </dd>
        </div>
      </dl>

      <h2 className={styles.itemsHeading}>{dict.payment.items}</h2>
      <ul className={styles.items}>
        {order.items.map((item, index) => (
          <li key={index} className={styles.item} data-testid="order-line">
            <span>
              <span className={styles.itemTitle}>{item.title}</span>
              {item.variant_title ? (
                <span className={styles.itemVariant}>
                  {" "}
                  · {item.variant_title}
                </span>
              ) : null}
              <span className={styles.itemQty}>
                {" "}
                {item.quantity} × {money(item.unit_price)}
              </span>
            </span>
            <span className={styles.itemTotal}>{money(item.total)}</span>
          </li>
        ))}
      </ul>

      <dl className={styles.totals}>
        <div>
          <dt>{dict.cart.subtotal}</dt>
          <dd>{money(order.subtotal)}</dd>
        </div>
        <div>
          <dt>{dict.cart.shipping}</dt>
          <dd>{money(order.shipping_total)}</dd>
        </div>
        <div className={styles.grandTotal}>
          <dt>{dict.cart.total}</dt>
          <dd data-testid="order-total">{money(order.total)}</dd>
        </div>
        <div className={styles.tax}>
          <dt>{dict.cart.tax}</dt>
          <dd>{money(order.tax_total)}</dd>
        </div>
      </dl>
    </div>
  )
}

/**
 * Renders one payment view. `view` always comes from the backend status
 * route; the Stripe success URL alone never shows "paid".
 */
export function PaymentStatus({
  locale,
  dict,
  view,
  order,
  orderLink,
  orderState,
}: {
  locale: Locale
  dict: Dictionary
  view: PaymentView
  order?: OrderSummary
  /** Link to the bookmarkable order page, shown on the return page. */
  orderLink?: string
  /** Order page only: a cancelled order is not thanked (B118-01). */
  orderState?: OrderState
}) {
  const p = dict.payment
  const back = (
    <p className={styles.actions}>
      <Link
        href={`/${locale}/cart`}
        className="button"
        data-testid="back-to-cart"
      >
        {p.backToCart}
      </Link>
      <Link href={`/${locale}`} className="button button-secondary">
        {p.backToShop}
      </Link>
    </p>
  )

  switch (view) {
    case "paid":
      return (
        <section data-state="paid" data-testid="order-state">
          <h1>
            {orderState === "cancelled" ? p.orderCancelledTitle : p.paidTitle}
          </h1>
          {orderState === "cancelled" ? (
            <StatusMessage tone="info" testId="order-cancelled">
              <p>{p.orderCancelledText}</p>
            </StatusMessage>
          ) : (
            <StatusMessage tone="success">
              <p>{p.paidText}</p>
            </StatusMessage>
          )}
          {order ? (
            <OrderConfirmation locale={locale} dict={dict} order={order} />
          ) : null}
          <p className={styles.hint}>
            {orderLink ? (
              <Link href={orderLink}>{p.bookmarkHint}</Link>
            ) : (
              p.bookmarkHint
            )}
          </p>
          <p className={styles.actions}>
            <Link href={`/${locale}`} className="button button-secondary">
              {p.backToShop}
            </Link>
          </p>
        </section>
      )
    case "pending":
      return (
        <section data-state="pending" data-testid="order-state">
          <h1>{p.pendingTitle}</h1>
          <PendingPoller
            text={{
              pending: p.pendingText,
              stalled: p.pendingStalled,
              checkAgain: p.checkAgain,
              checking: p.checking,
            }}
          />
        </section>
      )
    case "needs_attention":
      // Final state: payment captured, order not created. No retry, no
      // "pay again" link, no refund promise (CEO wording).
      return (
        <section data-state="needs_attention" data-testid="order-state">
          <h1>{p.needsAttentionTitle}</h1>
          <StatusMessage tone="warning">
            <p>{p.needsAttentionText}</p>
          </StatusMessage>
          <p className={styles.actions}>
            <Link href={`/${locale}`} className="button button-secondary">
              {p.backToShop}
            </Link>
          </p>
        </section>
      )
    case "failed":
    case "expired":
    case "canceled": {
      const title = {
        failed: p.failedTitle,
        expired: p.expiredTitle,
        canceled: p.canceledTitle,
      }[view]
      const text = {
        failed: p.failedText,
        expired: p.expiredText,
        canceled: p.canceledText,
      }[view]
      return (
        <section data-state={view} data-testid="order-state">
          <h1>{title}</h1>
          <StatusMessage tone="error">
            <p>{text}</p>
          </StatusMessage>
          {back}
        </section>
      )
    }
    default:
      return (
        <section data-state="no_access" data-testid="order-state">
          <h1>{p.noAccessTitle}</h1>
          <StatusMessage tone="info">
            <p>{p.noAccessText}</p>
          </StatusMessage>
          <p className={styles.actions}>
            <Link href={`/${locale}`} className="button button-secondary">
              {p.backToShop}
            </Link>
          </p>
        </section>
      )
  }
}
