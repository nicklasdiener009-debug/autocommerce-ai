// Real HTTP 404 for products that are unknown, unpublished or not displayable
// (AG-013-08). The product page streams (Partial Prerender), so a notFound()
// inside it is sent after a 200 status line. The proxy runs this check first.
import type { Locale } from "@/i18n/config"
import { toProductView } from "./catalogue"
import { BackendUnavailableError } from "./medusa/client"
import { getProductByHandle } from "./store"

/** "missing" only when the backend answered and has no displayable product. */
export async function productGate(
  locale: Locale,
  handle: string,
  find: typeof getProductByHandle = getProductByHandle
): Promise<"ok" | "missing"> {
  try {
    const raw = await find(locale, handle)
    return raw && toProductView(raw, locale) ? "ok" : "missing"
  } catch (error) {
    // An outage must not turn live products into 404s for crawlers.
    if (error instanceof BackendUnavailableError) return "ok"
    throw error
  }
}
