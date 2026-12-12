"use client"
import { useActionState, useEffect, useRef } from "react"
import type { Locale } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import { startCheckoutAction } from "@/lib/actions"
import {
  MAX_LENGTH,
  SHOWN_TOTAL_FIELD,
  emptyCheckoutState,
  postalCodeHtmlPattern,
  type CheckoutField,
  type CheckoutFormState,
} from "@/lib/checkout-form"
import type { CheckoutQuote } from "@/lib/checkout-quote"
import { legalHref } from "@/lib/legal"
import { formatMoney } from "@/lib/money"
import { StatusMessage } from "./StatusMessage"
import styles from "./CheckoutForm.module.css"

type Text = Dictionary["checkout"]
type LegalText = Dictionary["legal"]

interface FieldSpec {
  name: CheckoutField
  label: keyof Text
  type?: string
  autoComplete: string
  hint?: keyof Text
  optional?: boolean
  inputMode?: "email" | "numeric" | "text"
}

const contactFields: FieldSpec[] = [
  {
    name: "email",
    label: "email",
    type: "email",
    autoComplete: "email",
    hint: "emailHint",
    inputMode: "email",
  },
]

const addressFields: FieldSpec[] = [
  { name: "first_name", label: "firstName", autoComplete: "given-name" },
  { name: "last_name", label: "lastName", autoComplete: "family-name" },
  { name: "address_1", label: "address1", autoComplete: "address-line1" },
  {
    name: "address_2",
    label: "address2",
    autoComplete: "address-line2",
    optional: true,
  },
  {
    name: "postal_code",
    label: "postalCode",
    autoComplete: "postal-code",
    hint: "postalCodeHint",
  },
  { name: "city", label: "city", autoComplete: "address-level2" },
]

/** Errors that are temporary: the same details can simply be sent again. */
export const RETRYABLE_ERRORS = [
  "generic",
  "backend_unavailable",
  "rate_limited",
] as const

export function CheckoutFormView({
  locale,
  text,
  legal,
  shownTotalCents,
  quote,
  state,
  pending,
  action,
}: {
  locale: Locale
  text: Text
  legal: LegalText
  shownTotalCents: number | null
  quote: CheckoutQuote
  state: CheckoutFormState
  pending: boolean
  action: (formData: FormData) => void
}) {
  const hasFieldErrors = Object.keys(state.fieldErrors).length > 0
  const summaryRef = useRef<HTMLDivElement>(null)
  const erroredFields = [...contactFields, ...addressFields].filter(
    (field) => state.fieldErrors[field.name]
  )

  // Move focus to the error summary after each failed submission.
  useEffect(() => {
    if (state.formError || hasFieldErrors) summaryRef.current?.focus()
  }, [state, hasFieldErrors])

  const renderField = (field: FieldSpec) => {
    const id = `checkout-${field.name}`
    const error = state.fieldErrors[field.name]
    const describedBy = [
      field.hint ? `${id}-hint` : null,
      error ? `${id}-error` : null,
    ]
      .filter(Boolean)
      .join(" ")
    return (
      <div key={field.name} className={styles.field}>
        <label htmlFor={id}>
          {text[field.label] as string}
          {field.optional ? (
            <span className={styles.optional}> ({text.optional})</span>
          ) : null}
        </label>
        {field.hint ? (
          <p id={`${id}-hint`} className={styles.hint}>
            {text[field.hint] as string}
          </p>
        ) : null}
        <input
          id={id}
          name={field.name}
          type={field.type ?? "text"}
          inputMode={field.inputMode}
          autoComplete={field.autoComplete}
          required={!field.optional}
          maxLength={MAX_LENGTH[field.name]}
          pattern={
            field.name === "postal_code"
              ? postalCodeHtmlPattern[locale]
              : undefined
          }
          defaultValue={state.values[field.name] ?? ""}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
        />
        {error ? (
          <p
            id={`${id}-error`}
            className={styles.error}
            data-testid={`error-${field.name}`}
          >
            {text.errors[error]}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <form
      action={action}
      className={styles.form}
      noValidate
      aria-busy={pending || undefined}
      // Double-submit guard: Enter in a field must not resend while pending.
      onSubmit={(event) => {
        if (pending) event.preventDefault()
      }}
      data-testid="checkout-form"
    >
      <input type="hidden" name="locale" value={locale} />
      <input
        type="hidden"
        name={SHOWN_TOTAL_FIELD}
        value={shownTotalCents ?? ""}
      />
      {state.formError ? (
        <StatusMessage
          tone="error"
          testId="checkout-error"
          focusRef={summaryRef}
        >
          <p data-code={state.formError}>{text.errors[state.formError]}</p>
          {(RETRYABLE_ERRORS as readonly string[]).includes(state.formError) ? (
            <>
              <p>{text.retryHint}</p>
              <button
                type="submit"
                className="button"
                disabled={pending}
                data-testid="checkout-retry"
              >
                {pending ? text.submitting : text.retry}
              </button>
            </>
          ) : null}
        </StatusMessage>
      ) : hasFieldErrors ? (
        <StatusMessage
          tone="error"
          testId="checkout-error"
          focusRef={summaryRef}
        >
          <p>{text.errorSummary}</p>
          <ul>
            {erroredFields.map((field) => (
              <li key={field.name}>
                <a
                  href={`#checkout-${field.name}`}
                  onClick={(event) => {
                    event.preventDefault()
                    document.getElementById(`checkout-${field.name}`)?.focus()
                  }}
                >
                  {text[field.label] as string}
                </a>
                : {text.errors[state.fieldErrors[field.name]!]}
              </li>
            ))}
          </ul>
        </StatusMessage>
      ) : null}

      <fieldset className={styles.fieldset}>
        <legend>{text.contactLegend}</legend>
        {contactFields.map(renderField)}
      </fieldset>

      <fieldset className={styles.fieldset}>
        <legend>{text.addressLegend}</legend>
        <div className={styles.grid}>{addressFields.map(renderField)}</div>
        <div className={styles.field}>
          <label htmlFor="checkout-country">{text.country}</label>
          <p id="checkout-country-hint" className={styles.hint}>
            {text.countryFixedHint}
          </p>
          <input
            id="checkout-country"
            value={text.countryName}
            readOnly
            aria-describedby="checkout-country-hint"
            className={styles.readonly}
          />
        </div>
        <p className={styles.hint}>{text.billingNote}</p>
      </fieldset>

      <section
        className={styles.legal}
        aria-label={legal.checkoutLinksIntro}
        data-testid="checkout-legal"
      >
        <p data-testid="checkout-prices-note">{legal.checkoutPricesNote}</p>
        <p data-testid="checkout-withdrawal-note">
          {legal.checkoutWithdrawalNote}
        </p>
        <p>{legal.checkoutIntro}</p>
        <ul>
          <li>
            <a href={legalHref(locale, "terms")}>{legal.terms}</a>
          </li>
          <li>
            <a href={legalHref(locale, "privacy")}>{legal.privacy}</a>
          </li>
          <li>
            <a href={legalHref(locale, "withdrawal")}>{legal.withdrawal}</a>
          </li>
          <li>
            <a href={legalHref(locale, "withdrawal-form")}>
              {legal.withdrawalFormLink}
            </a>
          </li>
          <li>
            <a href={legalHref(locale, "shipping")}>{legal.shipping}</a>
          </li>
          <li>
            <a href={legalHref(locale, "imprint")}>{legal.imprint}</a>
          </li>
        </ul>
      </section>
      <p className={styles.testNote}>{text.testPaymentNote}</p>
      <section
        aria-label={text.orderSummaryLegend}
        data-testid="checkout-final-summary"
      >
        {quote.state === "ready" ? (
          <dl>
            <div>
              <dt>{text.shippingMethod}</dt>
              <dd data-testid="checkout-final-shipping">
                {quote.free
                  ? text.shippingFree
                  : formatMoney(quote.shipping, quote.currencyCode, locale)}
              </dd>
            </div>
            <div>
              <dt>{text.totalInclShipping}</dt>
              <dd data-testid="checkout-final-total">
                <strong>
                  {formatMoney(quote.total, quote.currencyCode, locale)}
                </strong>
              </dd>
            </div>
          </dl>
        ) : (
          <p role="status" data-testid="checkout-shipping-pending">
            {text.shippingPending}
          </p>
        )}
      </section>
      <button
        type="submit"
        className="button"
        disabled={pending || quote.state !== "ready"}
        data-testid="checkout-submit"
      >
        {pending ? text.submitting : legal.orderWithObligation}
      </button>
    </form>
  )
}

/** Guest checkout details; on success the server action redirects to Stripe. */
export function CheckoutForm({
  locale,
  text,
  legal,
  shownTotalCents,
  quote,
}: {
  locale: Locale
  text: Text
  legal: LegalText
  shownTotalCents: number | null
  quote: CheckoutQuote
}) {
  const [state, action, pending] = useActionState(
    startCheckoutAction,
    emptyCheckoutState
  )
  return (
    <CheckoutFormView
      locale={locale}
      text={text}
      legal={legal}
      shownTotalCents={shownTotalCents}
      quote={quote}
      state={state}
      pending={pending}
      action={action}
    />
  )
}
