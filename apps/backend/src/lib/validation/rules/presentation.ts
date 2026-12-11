import { LOCALES } from "../types"
import { blocked, isDemoPath, outcome, sorted, type Rule } from "./helpers"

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
  const badDemo: string[] = []
  const notShown: string[] = []
  for (const img of i.images) {
    if (img.kind === "local_demo") {
      if (!isDemoPath(img.url)) badDemo.push("invalid_demo_path")
      else if (img.outcome !== "ok") notShown.push("demo_not_ok")
      continue
    }
    const h = hostOf(img.url)
    if (!h || !(allowed.has(h.host) || allowed.has(h.hostname)))
      notShown.push(h?.host ?? "invalid_url")
  }
  if (badDemo.length > 0)
    return outcome("failed", "verified", "A local image is not a demo image.", {
      problems: sorted([...new Set(badDemo)]),
      hosts: sorted([...new Set(notShown)]),
    })
  return notShown.length > 0
    ? blocked("An image is not ready for the storefront.", {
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
