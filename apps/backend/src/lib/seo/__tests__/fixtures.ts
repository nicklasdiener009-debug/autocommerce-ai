import type { MetadataSubject } from "../metadata"
import type { ProductFacts } from "../structured-data"
import type { PageNode, SiteConfig } from "../types"

/** Synthetic fixtures only: no real shop, product or person. */

export const SITE: SiteConfig = { hosts: ["shop.example"] }
export const BASE = "https://shop.example"

export const GOOD_TITLE = {
  nl: "Synthetische bureaulamp met dimmer | Voorbeeldwinkel",
  de: "Synthetische Schreibtischlampe mit Dimmer | Beispiel",
  en: "Synthetic desk lamp with dimmer | Example shop store",
}
export const GOOD_DESCRIPTION = {
  nl: "Een synthetische bureaulamp voor tests, met traploze dimmer en warm licht. Alleen voorbeelddata.",
  de: "Eine synthetische Schreibtischlampe für Tests, mit stufenlosem Dimmer und warmem Licht. Nur Beispieldaten.",
  en: "A synthetic desk lamp for tests, with a stepless dimmer and warm light. Example data only, nothing real.",
}

export function cleanSubject(id = "prod_1"): MetadataSubject {
  return {
    subject: { type: "product", id },
    required_locales: ["nl", "de", "en"],
    locales: {
      nl: { title: `${GOOD_TITLE.nl}`, description: GOOD_DESCRIPTION.nl },
      de: { title: GOOD_TITLE.de, description: GOOD_DESCRIPTION.de },
      en: { title: GOOD_TITLE.en, description: GOOD_DESCRIPTION.en },
    },
  }
}

export function page(
  id: string,
  path: string,
  overrides: Partial<PageNode> = {}
): PageNode {
  const url = `${BASE}${path}`
  return {
    id,
    url,
    status: 200,
    indexable: true,
    locale: "nl",
    canonical: url,
    links: [],
    ...overrides,
  }
}

/** A small clean site: home links to two products that link back home. */
export function cleanGraph(): PageNode[] {
  return [
    page("home", "/", {
      is_root: true,
      links: [{ href: "/p/lamp" }, { href: `${BASE}/p/chair` }],
    }),
    page("lamp", "/p/lamp", {
      links: [{ href: "/" }],
      alternates: [{ locale: "de", url: `${BASE}/de/p/lamp` }],
      updated_at: "2026-12-01",
    }),
    page("lamp_de", "/de/p/lamp", {
      locale: "de",
      links: [{ href: "/" }],
      alternates: [{ locale: "nl", url: `${BASE}/p/lamp` }],
      updated_at: "2026-12-01T10:00:00Z",
    }),
    page("chair", "/p/chair", {
      links: [
        { href: "/de/p/lamp" },
        { href: "https://elsewhere.example/x" },
        { href: "mailto:help@shop.example" },
      ],
    }),
  ]
}

export const FACTS: ProductFacts = {
  product_id: "prod_1",
  name: "Synthetic desk lamp",
  description: "A synthetic lamp.",
  url: `${BASE}/p/lamp`,
  images: [`${BASE}/img/lamp.webp`],
  sku: "SKU-1",
  gtin: "4006381333931",
  brand: "Example",
  price: { amount_minor: 2499, currency: "eur" },
  availability: { state: "in_stock", verified: true },
}

export const LONG_TEXT_A =
  "This synthetic desk lamp has a warm light and a stepless dimmer so you can read late at night without straining your eyes or waking anyone"
export const LONG_TEXT_B =
  "A completely different text about a garden chair made of synthetic rattan that stays outside all year and dries quickly after rain showers"
