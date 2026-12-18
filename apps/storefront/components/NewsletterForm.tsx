"use client"
import { useActionState } from "react"
import type { Locale } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import {
  newsletterSignupAction,
  type NewsletterState,
} from "@/lib/self-service-actions"
import { StatusMessage } from "./StatusMessage"
import styles from "./CheckoutForm.module.css"

type Text = Dictionary["newsletterSignup"]

export function NewsletterFormView({
  locale,
  text,
  state,
  pending,
  action,
}: {
  locale: Locale
  text: Text
  state: NewsletterState
  pending: boolean
  action: (formData: FormData) => void
}) {
  const outcome = state.outcome
  const message =
    outcome === "received"
      ? text.received
      : outcome === "invalid"
        ? text.invalid
        : outcome === "rate_limited"
          ? text.rateLimited
          : outcome === "unavailable"
            ? text.unavailable
            : null
  const invalid = outcome === "invalid"
  return (
    <form
      action={action}
      noValidate
      className={styles.field}
      aria-labelledby="newsletter-heading"
      data-testid="newsletter-signup-form"
    >
      <h2 id="newsletter-heading" style={{ fontSize: "1rem", margin: 0 }}>
        {text.heading}
      </h2>
      <input type="hidden" name="locale" value={locale} />
      <label htmlFor="newsletter-email">{text.label}</label>
      <p id="newsletter-email-hint" className={styles.hint}>
        {text.hint}
      </p>
      <input
        id="newsletter-email"
        name="newsletter_email"
        type="email"
        inputMode="email"
        autoComplete="email"
        required
        maxLength={254}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={
          invalid
            ? "newsletter-email-hint newsletter-status"
            : "newsletter-email-hint"
        }
      />
      <button
        type="submit"
        className="button"
        disabled={pending}
        data-testid="newsletter-signup-submit"
      >
        {pending ? text.submitting : text.submit}
      </button>
      <div id="newsletter-status" aria-live="polite">
        {message ? (
          <StatusMessage
            tone={outcome === "received" ? "success" : "error"}
            testId="newsletter-signup-outcome"
          >
            <p data-outcome={outcome}>{message}</p>
          </StatusMessage>
        ) : null}
      </div>
    </form>
  )
}

export function NewsletterForm({
  locale,
  text,
}: {
  locale: Locale
  text: Text
}) {
  const [state, action, pending] = useActionState(newsletterSignupAction, {
    outcome: null,
  } as NewsletterState)
  return (
    <NewsletterFormView
      locale={locale}
      text={text}
      state={state}
      pending={pending}
      action={action}
    />
  )
}
