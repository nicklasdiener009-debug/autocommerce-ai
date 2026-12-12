import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { Suspense } from "react"
import { LoadingState, StatusMessage } from "@/components/StatusMessage"
import styles from "@/components/OrderFulfilment.module.css"
import { getDictionary } from "@/i18n"
import type { Locale } from "@/i18n/config"
import { requestOrderChangeAction } from "@/lib/actions"
import { isValidOrderRef } from "@/lib/cookies"
import { loadOrderStatus } from "@/lib/order-page"
import {
  REASONS,
  SUCCESS_STATES,
  readKind,
  readRequestState,
} from "@/lib/order-request"
import { pageLocale } from "@/lib/page-locale"
import { privateRobots } from "@/lib/seo"

export async function generateMetadata({
  params,
}: PageProps<"/[locale]/order/[ref]/request/[kind]">): Promise<Metadata> {
  const dict = getDictionary(await pageLocale()).orderStatus
  const kind = readKind((await params).kind)
  return {
    title: kind === "return" ? dict.returnTitle : dict.cancelTitle,
    robots: privateRobots,
  }
}

async function RequestForm({
  locale,
  params,
  searchParams,
}: {
  locale: Locale
  params: PageProps<"/[locale]/order/[ref]/request/[kind]">["params"]
  searchParams: PageProps<"/[locale]/order/[ref]/request/[kind]">["searchParams"]
}) {
  const { ref, kind: rawKind } = await params
  const kind = readKind(rawKind)
  if (!kind || !isValidOrderRef(ref)) notFound()
  const t = getDictionary(locale).orderStatus
  const state = readRequestState((await searchParams).state)
  const back = (
    <p className={styles.actions}>
      <Link
        href={`/${locale}/order/${ref}`}
        className="button button-secondary"
        data-testid="back-to-order"
      >
        {t.backToOrder}
      </Link>
    </p>
  )
  const title = kind === "return" ? t.returnTitle : t.cancelTitle
  if (state && SUCCESS_STATES.includes(state)) {
    return (
      <section data-testid="request-state" data-state={state}>
        <h1>{title}</h1>
        <StatusMessage tone="success">
          <p>{t.results[state]}</p>
        </StatusMessage>
        {back}
      </section>
    )
  }
  // The form is only offered while the backend allows the request; the
  // backend decides again when it is sent.
  const page = await loadOrderStatus(ref)
  if (page.kind === "unavailable") {
    return (
      <section data-testid="request-state" data-state="unavailable">
        <h1>{title}</h1>
        <StatusMessage tone="warning">
          <p>{t.results.unavailable}</p>
        </StatusMessage>
        {back}
      </section>
    )
  }
  const allowed =
    page.view === "paid" &&
    (kind === "cancel" ? page.actions?.can_cancel : page.actions?.can_return)
  if (!allowed) {
    const message =
      state ??
      (page.view === "paid" && page.actions?.cancellation_requested
        ? "cancellation_requested"
        : kind === "cancel"
          ? "not_cancellable"
          : "return_not_possible")
    return (
      <section data-testid="request-state" data-state={message}>
        <h1>{title}</h1>
        <StatusMessage tone="warning">
          <p>{t.results[message]}</p>
        </StatusMessage>
        {back}
      </section>
    )
  }
  const reasons = kind === "return" ? t.returnReasons : t.cancelReasons
  return (
    <section data-testid="request-form-section">
      <h1>{title}</h1>
      <p>{kind === "return" ? t.returnIntro : t.cancelIntro}</p>
      {state ? (
        <StatusMessage tone="error" testId="request-error">
          <p>{t.results[state]}</p>
        </StatusMessage>
      ) : null}
      <form
        action={requestOrderChangeAction}
        className={styles.form}
        data-testid="request-form"
      >
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="locale" value={locale} />
        <input type="hidden" name="ref" value={ref} />
        <div className={styles.field}>
          <label htmlFor="email">{t.emailLabel}</label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength={254}
            aria-describedby="email-hint"
          />
          <span id="email-hint" className={styles.hint}>
            {t.emailHint}
          </span>
        </div>
        <div className={styles.field}>
          <label htmlFor="reason">{t.reasonLabel}</label>
          <select id="reason" name="reason" required defaultValue="other">
            {REASONS[kind].map((code) => (
              <option key={code} value={code}>
                {reasons[code]}
              </option>
            ))}
          </select>
        </div>
        <p className={styles.actions}>
          <button type="submit" className="button" data-testid="request-submit">
            {t.submit}
          </button>
          <Link
            href={`/${locale}/order/${ref}`}
            className="button button-secondary"
          >
            {t.backToOrder}
          </Link>
        </p>
      </form>
    </section>
  )
}

/** Cancel or return request form; needs this browser's order cookie. */
export default async function RequestPage({
  params,
  searchParams,
}: PageProps<"/[locale]/order/[ref]/request/[kind]">) {
  const locale = await pageLocale()
  const dict = getDictionary(locale)
  return (
    <Suspense fallback={<LoadingState label={dict.states.loading} />}>
      <RequestForm
        locale={locale}
        params={params}
        searchParams={searchParams}
      />
    </Suspense>
  )
}
