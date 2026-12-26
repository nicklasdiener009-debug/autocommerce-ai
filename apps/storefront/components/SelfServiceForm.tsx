"use client"
import { startTransition, useActionState, useEffect, useRef } from "react"
import type { Locale } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import {
  cancelRequestAction,
  privacyRequestAction,
  withdrawalRequestAction,
  orderLinesAction,
  returnRequestAction,
} from "@/lib/self-service-actions"
import {
  CANCEL_REASONS,
  MAX_MESSAGE,
  PRIVACY_KINDS,
  RETURN_REASONS,
  emptyLinesState,
  emptyServiceState,
  outcomeText,
  QTY_PREFIX,
  type LinesState,
  type ServiceField,
  type ServiceKind,
  type ServiceState,
} from "@/lib/self-service"
import { StatusMessage } from "./StatusMessage"
import styles from "./CheckoutForm.module.css"

type Text = Dictionary["service"]

const actions = {
  cancel: cancelRequestAction,
  return: returnRequestAction,
  privacy: privacyRequestAction,
  withdraw: withdrawalRequestAction,
}

export function SelfServiceFormView({
  kind,
  locale,
  text,
  orderRef,
  state,
  pending,
  action,
  linesState = emptyLinesState,
  linesPending = false,
  loadLines,
}: {
  kind: ServiceKind
  locale: Locale
  text: Text
  /** Order reference from the order status link (not secret). */
  orderRef: string | null
  state: ServiceState
  pending: boolean
  action: (formData: FormData) => void
  /** Return form only: the units the customer can still send back. */
  linesState?: LinesState
  linesPending?: boolean
  loadLines?: (formData: FormData) => void
}) {
  const noticeRef = useRef<HTMLDivElement>(null)
  const errored = (Object.keys(state.fieldErrors) as ServiceField[]).filter(
    (f) => state.fieldErrors[f]
  )
  const hasNotice = state.outcome !== null || errored.length > 0

  // Move focus to the result or the error summary after each submit.
  useEffect(() => {
    if (hasNotice) noticeRef.current?.focus()
  }, [state, hasNotice])

  const labelOf = (field: ServiceField): string =>
    field === "display_id"
      ? text.orderNumber
      : field === "email"
        ? text.email
        : field === "kind"
          ? text.requestKind
          : field === "message"
            ? text.message
            : field === "lines"
              ? text.pickerLegend
              : field === "name"
                ? text.name
                : text.reason

  const describedBy = (field: ServiceField, hint: boolean) =>
    [
      hint ? `svc-${field}-hint` : null,
      state.fieldErrors[field] ? `svc-${field}-error` : null,
    ]
      .filter(Boolean)
      .join(" ") || undefined

  const fieldError = (field: ServiceField) => {
    const key = state.fieldErrors[field]
    return key ? (
      <p
        id={`svc-${field}-error`}
        className={styles.error}
        data-testid={`error-${field}`}
      >
        {text.fieldErrors[key]}
      </p>
    ) : null
  }

  const reasons = kind === "cancel" ? CANCEL_REASONS : RETURN_REASONS
  const received =
    state.outcome === "received" || state.outcome === "received_ack_pending"
  // The picker disappears after a sent request; asking again shows it again.
  const lines = received ? null : linesState.lines
  const linesOutcome = lines ? null : linesState.outcome

  return (
    <form
      action={action}
      className={styles.form}
      noValidate
      data-testid={`service-form-${kind}`}
    >
      <input type="hidden" name="locale" value={locale} />
      {orderRef ? (
        <input type="hidden" name="order_ref" value={orderRef} />
      ) : null}

      {state.outcome ? (
        <StatusMessage
          tone={received ? "success" : "error"}
          testId="service-outcome"
          focusRef={noticeRef}
        >
          <p data-outcome={state.outcome}>
            {outcomeText(kind, state.outcome, text.outcomes)}
          </p>
        </StatusMessage>
      ) : errored.length > 0 ? (
        <StatusMessage
          tone="error"
          testId="service-errors"
          focusRef={noticeRef}
        >
          <p>{text.errorSummary}</p>
          <ul>
            {errored.map((field) => (
              <li key={field}>
                <a
                  href={`#svc-${field}`}
                  onClick={(event) => {
                    event.preventDefault()
                    document.getElementById(`svc-${field}`)?.focus()
                  }}
                >
                  {labelOf(field)}
                </a>
                : {text.fieldErrors[state.fieldErrors[field]!]}
              </li>
            ))}
          </ul>
        </StatusMessage>
      ) : null}

      {kind !== "privacy" ? (
        <div className={styles.field}>
          <label htmlFor="svc-display_id">{text.orderNumber}</label>
          <p id="svc-display_id-hint" className={styles.hint}>
            {text.orderNumberHint}
          </p>
          <input
            id="svc-display_id"
            name="display_id"
            inputMode="numeric"
            autoComplete="off"
            required
            maxLength={11}
            defaultValue={state.values.display_id ?? ""}
            aria-invalid={state.fieldErrors.display_id ? true : undefined}
            aria-describedby={describedBy("display_id", true)}
          />
          {fieldError("display_id")}
        </div>
      ) : null}

      <div className={styles.field}>
        <label htmlFor="svc-email">{text.email}</label>
        <p id="svc-email-hint" className={styles.hint}>
          {text.emailHint}
        </p>
        <input
          id="svc-email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          required
          maxLength={254}
          defaultValue={state.values.email ?? ""}
          aria-invalid={state.fieldErrors.email ? true : undefined}
          aria-describedby={describedBy("email", true)}
        />
        {fieldError("email")}
      </div>

      {kind === "privacy" ? (
        <fieldset
          className={styles.fieldset}
          aria-describedby={describedBy("kind", false)}
        >
          <legend>{text.requestKind}</legend>
          {PRIVACY_KINDS.map((value) => (
            <label key={value}>
              <input
                type="radio"
                name="kind"
                value={value}
                required
                defaultChecked={state.values.kind === value}
              />{" "}
              {value === "access" ? text.kindAccess : text.kindDeletion}
            </label>
          ))}
          {fieldError("kind")}
        </fieldset>
      ) : kind === "withdraw" ? (
        <div className={styles.field}>
          <label htmlFor="svc-name">{text.name}</label>
          <input
            id="svc-name"
            name="name"
            autoComplete="name"
            required
            maxLength={200}
            defaultValue={state.values.name ?? ""}
            aria-invalid={state.fieldErrors.name ? true : undefined}
            aria-describedby={describedBy("name", false)}
          />
          {fieldError("name")}
        </div>
      ) : (
        <div className={styles.field}>
          <label htmlFor="svc-reason">{text.reason}</label>
          <select
            id="svc-reason"
            name="reason"
            defaultValue={state.values.reason ?? reasons[0]}
          >
            {reasons.map((value) => (
              <option key={value} value={value}>
                {text.reasons[value]}
              </option>
            ))}
          </select>
        </div>
      )}

      {kind === "privacy" ? (
        <div className={styles.field}>
          <label htmlFor="svc-message">
            {text.message}
            <span className={styles.optional}> ({text.optional})</span>
          </label>
          <p id="svc-message-hint" className={styles.hint}>
            {text.messageHint}
          </p>
          <textarea
            id="svc-message"
            name="message"
            rows={4}
            maxLength={MAX_MESSAGE}
            defaultValue={state.values.message ?? ""}
            aria-describedby={describedBy("message", true)}
          />
        </div>
      ) : null}

      {(kind === "return" || kind === "withdraw") && loadLines ? (
        <div className={styles.field}>
          <button
            // type=button: Enter in a field must send the request, not load items.
            type="button"
            onClick={(event) => {
              const form = event.currentTarget.form
              if (form) startTransition(() => loadLines(new FormData(form)))
            }}
            className="button"
            disabled={pending || linesPending}
            data-testid="service-load-lines"
            aria-describedby="svc-lines-intro"
          >
            {linesPending ? text.loadingItems : text.loadItems}
          </button>
          <p id="svc-lines-intro" className={styles.hint}>
            {text.pickerHint}
          </p>
          {linesOutcome ? (
            <p role="alert" data-testid="service-lines-error">
              {outcomeText(kind, linesOutcome, text.outcomes)}
            </p>
          ) : null}
        </div>
      ) : null}

      {lines ? (
        <fieldset
          id="svc-lines"
          tabIndex={-1}
          className={styles.fieldset}
          data-testid="service-lines"
          aria-describedby={describedBy("lines", false)}
        >
          <legend>{text.pickerLegend}</legend>
          <input type="hidden" name="lines_loaded" value="1" />
          {lines.map((line, index) => {
            const id = `svc-qty-${index + 1}`
            return (
              <div key={line.order_line_id} className={styles.field}>
                <label htmlFor={id}>
                  {text.item} {index + 1}{" "}
                  <span className={styles.hint}>
                    (
                    {text.pickedOf.replace(
                      "{max}",
                      String(line.returnable_quantity)
                    )}
                    )
                  </span>
                </label>
                <input
                  id={id}
                  name={`${QTY_PREFIX}${line.order_line_id}`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={line.returnable_quantity}
                  step={1}
                  defaultValue={0}
                  disabled={line.returnable_quantity === 0}
                  data-testid={`service-qty-${index + 1}`}
                />
              </div>
            )
          })}
          {fieldError("lines")}
        </fieldset>
      ) : null}

      <button
        type="submit"
        className="button"
        disabled={pending}
        data-testid="service-submit"
      >
        {pending
          ? text.submitting
          : kind === "withdraw"
            ? text.withdrawConfirm
            : text.submit}
      </button>
    </form>
  )
}

export function SelfServiceForm({
  kind,
  locale,
  text,
  orderRef,
}: {
  kind: ServiceKind
  locale: Locale
  text: Text
  orderRef: string | null
}) {
  const [state, action, pending] = useActionState(
    actions[kind],
    emptyServiceState
  )
  const [linesState, loadLines, linesPending] = useActionState(
    orderLinesAction,
    emptyLinesState
  )
  return (
    <SelfServiceFormView
      kind={kind}
      locale={locale}
      text={text}
      orderRef={orderRef}
      state={state}
      pending={pending}
      action={action}
      linesState={linesState}
      linesPending={linesPending}
      loadLines={
        kind === "return" || kind === "withdraw" ? loadLines : undefined
      }
    />
  )
}
