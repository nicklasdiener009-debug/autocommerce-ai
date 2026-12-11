import { LOCALES } from "../types"
import { blocked, outcome, sorted, type Rule } from "./helpers"

/** Stage 10: presentation. */

function hostOf(url: string): { host: string; hostname: string } | null {
  try {
    const u = new URL(url)
    return { host: u.host.toLowerCase(), hostname: u.hostname.toLowerCase() }
  } catch {
    return null
  }
}

export const presentationImages: Rule = (i) => {
  if (i.images.length === 0)
    return blocked("The product has no images.", { reason: "no_images" })
  const allowed = new Set(i.storefront_image_hosts.map((h) => h.toLowerCase()))
  const notShown = i.images
    .filter((img) => {
      if (img.kind === "local_demo") return false
      const h = hostOf(img.url)
      return !h || !(allowed.has(h.host) || allowed.has(h.hostname))
    })
    .map((img) => hostOf(img.url)?.host ?? "invalid_url")
  return notShown.length > 0
    ? blocked("An image host is not configured for the storefront.", {
        hosts: sorted([...new Set(notShown)]),
      })
    : outcome("passed", "verified", "The storefront can show every image.")
}

export const presentationLocales: Rule = (i) => {
  const missing = LOCALES.filter((l) => !i.content[l])
  return missing.length > 0
    ? blocked("A locale has no content row of its own.", {
        missing_rows: missing,
      })
    : outcome(
        "passed",
        "verified",
        "de-DE and nl-NL each have their own content."
      )
}
