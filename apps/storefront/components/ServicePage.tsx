import Link from "next/link"
import { Suspense } from "react"
import type { Locale } from "@/i18n/config"
import { getDictionary } from "@/i18n"
import { isValidOrderRef } from "@/lib/cookies"
import type { ServiceKind } from "@/lib/self-service"
import { SelfServiceForm } from "./SelfServiceForm"
import { LoadingState } from "./StatusMessage"

const TITLES = {
  cancel: ["cancelTitle", "cancelIntro"],
  return: ["returnTitle", "returnIntro"],
  privacy: ["privacyTitle", "privacyIntro"],
  withdraw: ["withdrawTitle", "withdrawIntro"],
} as const

async function Body({
  kind,
  locale,
  searchParams,
}: {
  kind: ServiceKind
  locale: Locale
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const dict = getDictionary(locale)
  const text = dict.service
  const { order } = await searchParams
  // Only the (non-secret) order reference travels in the link; the token
  // stays in this browser's httpOnly cookie. No e-mail or name in any URL.
  const orderRef =
    typeof order === "string" && isValidOrderRef(order) ? order : null
  const [titleKey, introKey] = TITLES[kind]
  return (
    <section data-testid={`service-${kind}`}>
      <h1>{text[titleKey]}</h1>
      <p>{text[introKey]}</p>
      {kind !== "privacy" ? <p>{text.orderProofHint}</p> : null}
      <SelfServiceForm
        kind={kind}
        locale={locale}
        text={text}
        orderRef={orderRef}
      />
      <p>
        {orderRef ? (
          <Link href={`/${locale}/order/${orderRef}`}>{text.backToStatus}</Link>
        ) : (
          <Link href={`/${locale}`}>{text.backToShop}</Link>
        )}
      </p>
    </section>
  )
}

export function ServicePage({
  kind,
  locale,
  searchParams,
}: {
  kind: ServiceKind
  locale: Locale
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  return (
    <Suspense
      fallback={<LoadingState label={getDictionary(locale).states.loading} />}
    >
      <Body kind={kind} locale={locale} searchParams={searchParams} />
    </Suspense>
  )
}
