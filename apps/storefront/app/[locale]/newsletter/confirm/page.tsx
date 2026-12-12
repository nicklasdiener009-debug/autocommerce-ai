import type { Metadata } from "next"
import Link from "next/link"
import { Suspense } from "react"
import { LoadingState, StatusMessage } from "@/components/StatusMessage"
import { getDictionary } from "@/i18n"
import type { Locale } from "@/i18n/config"
import { confirmNewsletterAction } from "@/lib/actions"
import {
  readConfirmParams,
  readConfirmState,
  type ConfirmState,
} from "@/lib/newsletter-confirm"
import { pageLocale } from "@/lib/page-locale"

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: getDictionary(await pageLocale()).newsletter.title,
    // The link holds a secret token: never index it, never send it as referrer.
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  }
}

const TONE = {
  success: "success",
  invalid: "error",
  rate_limited: "warning",
  unavailable: "warning",
} as const

function Result({ locale, state }: { locale: Locale; state: ConfirmState }) {
  const t = getDictionary(locale).newsletter
  const copy = {
    success: [t.successTitle, t.successText],
    invalid: [t.invalidTitle, t.invalidText],
    rate_limited: [t.rateLimitedTitle, t.rateLimitedText],
    unavailable: [t.unavailableTitle, t.unavailableText],
  }[state]
  return (
    <div data-testid="newsletter-state" data-state={state}>
      <StatusMessage tone={TONE[state]} title={copy[0]}>
        <p>{copy[1]}</p>
      </StatusMessage>
      <Link href={`/${locale}`} className="button">
        {t.backToShop}
      </Link>
    </div>
  )
}

async function Confirm({
  locale,
  searchParams,
}: {
  locale: Locale
  searchParams: PageProps<"/[locale]/newsletter/confirm">["searchParams"]
}) {
  const query = await searchParams
  const state = readConfirmState(query.state)
  if (state) return <Result locale={locale} state={state} />
  const params = readConfirmParams(query)
  if (!params) return <Result locale={locale} state="invalid" />
  const t = getDictionary(locale).newsletter
  // A button, not a GET: mail scanners and link previews open links too.
  return (
    <form action={confirmNewsletterAction} data-testid="newsletter-confirm">
      <p>{t.intro}</p>
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="store" value={params.store} />
      <input type="hidden" name="subject" value={params.subject} />
      <input type="hidden" name="token" value={params.token} />
      <button type="submit" className="button" data-testid="newsletter-submit">
        {t.confirm}
      </button>
    </form>
  )
}

/** Target of the double opt-in link (AG-013-03 route, AG-013-04 page). */
export default async function NewsletterConfirmPage({
  searchParams,
}: PageProps<"/[locale]/newsletter/confirm">) {
  const locale = await pageLocale()
  const dict = getDictionary(locale)
  return (
    <section>
      <h1>{dict.newsletter.title}</h1>
      <Suspense fallback={<LoadingState label={dict.states.loading} />}>
        <Confirm locale={locale} searchParams={searchParams} />
      </Suspense>
    </section>
  )
}
