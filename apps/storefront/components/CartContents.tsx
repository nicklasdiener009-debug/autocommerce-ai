import Link from "next/link"
import type { Locale } from "@/i18n/config"
import { fill, type Dictionary } from "@/i18n/types"
import { MAX_LINE_QUANTITY, type CartView } from "@/lib/cart"
import type { Money } from "@/lib/catalogue"
import { formatMoney } from "@/lib/money"
import { freeShippingAmount } from "@/lib/shipping"
import { CatalogueImage } from "./CatalogueImage"
import { QuantitySelect } from "./QuantitySelect"
import { StatusMessage } from "./StatusMessage"
import styles from "./CartContents.module.css"

type FormAction = (formData: FormData) => void | Promise<void>

export type CartNotice = "reset" | "update_error" | "payment_pending" | null

function show(money: Money | null, locale: Locale): string {
  return money
    ? (formatMoney(money.amount, money.currencyCode, locale) ?? "–")
    : "–"
}

export function CartNoticeMessage({
  notice,
  dict,
  locale,
}: {
  notice: CartNotice
  dict: Dictionary
  locale: Locale
}) {
  if (notice === "reset")
    return (
      <StatusMessage tone="warning" testId="cart-reset-notice">
        <p>{dict.cart.resetNotice}</p>
      </StatusMessage>
    )
  // B133-09: the cart is kept; reloading shows it again (or the order once
  // the payment is confirmed and the cart became an order).
  if (notice === "payment_pending")
    return (
      <StatusMessage tone="warning" testId="cart-payment-pending">
        <p>{dict.cart.paymentPending}</p>
        <p>
          <a href={`/${locale}/cart`} data-testid="cart-reload">
            {dict.cart.reload}
          </a>
        </p>
      </StatusMessage>
    )
  if (notice === "update_error")
    return (
      <StatusMessage tone="error" testId="cart-update-error">
        <p>{dict.cart.updateError}</p>
      </StatusMessage>
    )
  return null
}

/** Order totals exactly as the backend computed them. */
export function CartTotals({
  cart,
  dict,
  locale,
}: {
  cart: CartView
  dict: Dictionary
  locale: Locale
}) {
  return (
    <dl className={styles.totals} data-testid="cart-totals">
      <div>
        <dt>{dict.cart.subtotal}</dt>
        <dd>{show(cart.subtotal, locale)}</dd>
      </div>
      <div>
        <dt>{dict.cart.shipping}</dt>
        <dd>
          {cart.hasShippingMethod
            ? show(cart.shippingTotal, locale)
            : dict.cart.shippingAtCheckout}
          {!cart.hasShippingMethod || (cart.shippingTotal?.amount ?? 0) > 0 ? (
            <small data-testid="free-shipping-hint" className={styles.hint}>
              {fill(dict.cart.freeShippingHint, {
                amount: freeShippingAmount(locale),
              })}
            </small>
          ) : null}
        </dd>
      </div>
      <div className={styles.total}>
        <dt>{dict.cart.total}</dt>
        <dd data-testid="cart-total">{show(cart.total, locale)}</dd>
      </div>
      <div className={styles.tax}>
        <dt>{dict.cart.tax}</dt>
        <dd>{show(cart.taxTotal, locale)}</dd>
      </div>
    </dl>
  )
}

export function CartContents({
  locale,
  dict,
  cart,
  notice,
  updateAction,
  removeAction,
}: {
  locale: Locale
  dict: Dictionary
  cart: CartView | null
  notice: CartNotice
  updateAction: FormAction
  removeAction: FormAction
}) {
  if (!cart || cart.lines.length === 0) {
    return (
      <>
        <CartNoticeMessage notice={notice} dict={dict} locale={locale} />
        <div className={styles.empty} data-testid="cart-empty">
          <p>{dict.cart.empty}</p>
          <Link href={`/${locale}`} className="button">
            {dict.cart.emptyCta}
          </Link>
        </div>
      </>
    )
  }

  return (
    <>
      <CartNoticeMessage notice={notice} dict={dict} locale={locale} />
      <div className={styles.layout}>
        <ul
          className={styles.lines}
          aria-label={dict.cart.title}
          data-testid="cart-lines"
        >
          {cart.lines.map((line) => (
            <li key={line.id} className={styles.line} data-testid="cart-line">
              {line.image ? (
                <CatalogueImage
                  src={line.image}
                  alt=""
                  size={96}
                  sizes="96px"
                  className={styles.thumb}
                />
              ) : (
                <span className={styles.thumb} aria-hidden="true" />
              )}
              <div className={styles.info}>
                <p className={styles.lineTitle}>
                  {line.handle ? (
                    <Link href={`/${locale}/products/${line.handle}`}>
                      {line.title}
                    </Link>
                  ) : (
                    line.title
                  )}
                </p>
                {line.variantTitle ? (
                  <p className={styles.variant}>{line.variantTitle}</p>
                ) : null}
                <p className={styles.unit}>
                  <span className="visually-hidden">
                    {dict.cart.unitPrice}:{" "}
                  </span>
                  {show(line.unitPrice, locale)}
                </p>
              </div>
              <form action={updateAction} className={styles.qtyForm}>
                <input type="hidden" name="locale" value={locale} />
                <input type="hidden" name="line_id" value={line.id} />
                <label>
                  <span className="visually-hidden">
                    {fill(dict.cart.quantityFor, { title: line.title })}
                  </span>
                  <QuantitySelect
                    key={line.quantity}
                    defaultValue={line.quantity}
                    max={MAX_LINE_QUANTITY}
                  />
                </label>
                <button
                  type="submit"
                  className="button button-secondary"
                  aria-label={fill(dict.cart.updateQuantityFor, {
                    title: line.title,
                  })}
                >
                  {dict.cart.updateQuantity}
                </button>
              </form>
              <p className={styles.lineTotal}>
                <span className="visually-hidden">{dict.cart.lineTotal}: </span>
                {show(line.lineTotal, locale)}
              </p>
              <form action={removeAction}>
                <input type="hidden" name="locale" value={locale} />
                <input type="hidden" name="line_id" value={line.id} />
                <button
                  type="submit"
                  className="button-link"
                  aria-label={fill(dict.cart.removeItem, { title: line.title })}
                  data-testid="cart-line-remove"
                >
                  {dict.cart.remove}
                </button>
              </form>
            </li>
          ))}
        </ul>
        <aside
          className={styles.summary}
          aria-labelledby="cart-summary-heading"
        >
          <h2 id="cart-summary-heading">{dict.cart.summary}</h2>
          <CartTotals cart={cart} dict={dict} locale={locale} />
          <p className={styles.note}>{dict.cart.inclVatNote}</p>
          <p className={styles.note}>
            {fill(dict.cart.maxQuantityHint, { max: MAX_LINE_QUANTITY })}
          </p>
          <Link
            href={`/${locale}/checkout`}
            className="button"
            data-testid="checkout-button"
          >
            {dict.cart.checkout}
          </Link>
          <Link href={`/${locale}`} className={styles.continue}>
            {dict.cart.continueShopping}
          </Link>
        </aside>
      </div>
    </>
  )
}
