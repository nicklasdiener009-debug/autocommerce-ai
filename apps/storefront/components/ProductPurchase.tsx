"use client"
import Link from "next/link"
import { useActionState, useState } from "react"
import type { Locale } from "@/i18n/config"
import { fill, type Dictionary } from "@/i18n/types"
import { addToCartAction, type AddToCartState } from "@/lib/actions"
import { MAX_LINE_QUANTITY } from "@/lib/cart"
import {
  defaultSelection,
  findVariant,
  type ProductView,
} from "@/lib/catalogue"
import { formatMoney } from "@/lib/money"
import { StatusMessage } from "./StatusMessage"
import styles from "./ProductPurchase.module.css"

const initialState: AddToCartState = { status: "idle" }

/** Variant selection, availability and add to cart for one product. */
export function ProductPurchase({
  locale,
  product,
  text,
}: {
  locale: Locale
  product: Pick<ProductView, "id" | "variants" | "options">
  text: Dictionary["product"]
}) {
  const [selection, setSelection] = useState(() => defaultSelection(product))
  const [state, formAction, pending] = useActionState(
    addToCartAction,
    initialState
  )
  const variant = findVariant(product, selection)
  const price = variant?.price
    ? formatMoney(variant.price.amount, variant.price.currencyCode, locale)
    : null
  const canAdd = Boolean(variant?.available)

  return (
    <form action={formAction} className={styles.purchase}>
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="variant_id" value={variant?.id ?? ""} />

      {product.options.map((option) => (
        <fieldset key={option.id} className={styles.option}>
          <legend className={styles.legend}>
            {fill(text.optionLegend, { option: option.title })}
          </legend>
          <div className={styles.values}>
            {option.values.map((value, index) => {
              const id = `${product.id}-${option.id}-${index}`
              return (
                <span key={value} className={styles.value}>
                  <input
                    type="radio"
                    id={id}
                    name={`option-${option.id}`}
                    value={value}
                    checked={selection[option.id] === value}
                    onChange={() =>
                      setSelection((current) => ({
                        ...current,
                        [option.id]: value,
                      }))
                    }
                  />
                  <label htmlFor={id}>{value}</label>
                </span>
              )
            })}
          </div>
        </fieldset>
      ))}

      <p className={styles.price} data-testid="product-price">
        {price ?? text.unavailable}{" "}
        {price ? <span className={styles.vat}>{text.inclVat}</span> : null}
      </p>

      <p
        className={canAdd ? styles.inStock : styles.unavailable}
        data-testid={canAdd ? "variant-availability" : "product-unavailable"}
        aria-live="polite"
      >
        {canAdd ? text.inStock : text.unavailableHint}
      </p>

      <div className={styles.row}>
        <label className={styles.quantity}>
          <span>{text.quantity}</span>
          <select name="quantity" defaultValue="1" disabled={!canAdd}>
            {Array.from({ length: MAX_LINE_QUANTITY }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="button"
          disabled={!canAdd || pending}
          data-testid="add-to-cart"
        >
          {pending ? text.adding : canAdd ? text.addToCart : text.unavailable}
        </button>
      </div>

      {state.status === "added" && !pending ? (
        <StatusMessage tone="success" testId="add-to-cart-success">
          <p>
            {text.added} <Link href={`/${locale}/cart`}>{text.viewCart}</Link>
          </p>
        </StatusMessage>
      ) : null}
      {state.status === "error" && !pending ? (
        <StatusMessage tone="error" testId="add-to-cart-error">
          <p>{text.addError}</p>
        </StatusMessage>
      ) : null}
      {state.status === "unavailable" && !pending ? (
        <StatusMessage tone="error" testId="add-to-cart-unavailable">
          <p>{text.addUnavailable}</p>
        </StatusMessage>
      ) : null}
      {state.status === "payment_pending" && !pending ? (
        <StatusMessage tone="warning" testId="add-to-cart-payment-pending">
          <p>
            {text.addPaymentPending}{" "}
            <Link href={`/${locale}/cart`}>{text.viewCart}</Link>
          </p>
        </StatusMessage>
      ) : null}
      {state.status === "limit" && !pending ? (
        <StatusMessage tone="error" testId="add-to-cart-limit">
          <p>
            {fill(text.quantityLimitReached, {
              max: MAX_LINE_QUANTITY,
            })}
          </p>
        </StatusMessage>
      ) : null}
    </form>
  )
}
