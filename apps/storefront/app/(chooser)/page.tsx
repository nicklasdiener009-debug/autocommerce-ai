import { cookies, headers } from "next/headers"
import { Suspense } from "react"
import { MarketChooser } from "@/components/MarketChooser"
import { isLocale, localeFromAcceptLanguage, type Locale } from "@/i18n/config"
import { LOCALE_COOKIE } from "@/lib/cookies"

async function SuggestedChooser() {
  const saved = (await cookies()).get(LOCALE_COOKIE)?.value
  const suggested: Locale | null = isLocale(saved)
    ? saved
    : localeFromAcceptLanguage((await headers()).get("accept-language"))
  return <MarketChooser suggested={suggested} />
}

/** `/`: market chooser. Pre-selects from a saved choice or Accept-Language, never redirects. */
export default function ChooserPage() {
  return (
    <Suspense fallback={<MarketChooser suggested={null} />}>
      <SuggestedChooser />
    </Suspense>
  )
}
