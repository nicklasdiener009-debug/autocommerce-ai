import { validateGtin } from "../../supplier/normalise/gtin"
import { screenClaims } from "../../validation/rules/claims"
import {
  isBlank,
  prepareText,
  stripInvisible,
} from "../../validation/rules/helpers"
import {
  LOCALES,
  type Locale,
  type ValidationInputs,
} from "../../validation/types"
import type { StoreProfile } from "../types"
import { LaunchError } from "./errors"

/**
 * Content gate of a publication (AG-007-22): a product goes online in a store
 * only with customer-ready content. Pure, fail-closed: anything it cannot
 * read is a reason too. It runs on top of the validation run and the
 * approval, never instead of them. Every reason has a stable `code` the admin
 * sees in the 409 `content_gate_failed` answer; texts are never echoed (they
 * may hold contact details), only field names and ids.
 */

/** Facts of the Medusa product that validation inputs do not carry. */
export type ProductContentFacts = {
  images: { url: string; alt: string | null }[]
  variants: {
    id: string
    weight_g: number | null
    length_mm: number | null
    width_mm: number | null
    height_mm: number | null
  }[]
}

export type GateReason = {
  code: string
  /** `nl-NL.title`, `image:<index>`, `variant:<id>` ... never the text itself. */
  field?: string
  detail?: string
}

export const TITLE_MIN_CHARS = 10
export const DESCRIPTION_MIN_CHARS = 60
export const ALT_MIN_CHARS = 3

const norm = (s: string) =>
  stripInvisible(s).normalize("NFC").trim().toLowerCase()
const words = (s: string) => norm(s).match(/[\p{L}\p{N}']+/gu) ?? []

// --- Language leftovers ------------------------------------------------------

/** Function words that are English only; "in", "an", "is", "on" are not. */
const EN = new Set(
  "the and with for this that your you are our from have can which these those its please".split(
    " "
  )
)
const NATIVE: Record<Locale, Set<string>> = {
  "nl-NL": new Set(
    "de het een en van voor met is op te niet dat die ook zijn naar bij".split(
      " "
    )
  ),
  "de-DE": new Set(
    "der die das und mit für ist ein eine nicht zu von auf bei auch sind den dem".split(
      " "
    )
  ),
}

/** English text where the locale's language belongs. */
function looksEnglish(text: string, locale: Locale, min: number): boolean {
  const w = words(text)
  const en = w.filter((x) => EN.has(x)).length
  const native = w.filter((x) => NATIVE[locale].has(x)).length
  return en >= min && en > native
}

// --- Supplier boilerplate, claims, discounts --------------------------------

const BOILERPLATE: readonly RegExp[] = [
  /lorem ipsum/i,
  /(?<![\p{L}\p{N}])(?:n\/a|tbd|todo|tba)(?![\p{L}\p{N}])/iu,
  /\b(?:no|keine|geen)\s+(?:description|beschreibung|beschrijving)\b/i,
  /\b(?:package|packing|pack)\s+(?:includes?|list|contents?)\b/i,
  /\bitem description\b/i,
  /\bproduct description\b/i,
  /\b(?:aliexpress|alibaba|dhgate|temu|dropship\w*|wholesale)\b/i,
  /\b(?:our|the) supplier\b|\bunser(?:e|en)? lieferant\b|\bonze leverancier\b/i,
  /\bclick here\b|\bhier klicken\b|\bklik hier\b/i,
]

const BEST_PRICE: readonly RegExp[] = [
  /\b(?:best|lowest|cheapest|unbeatable)\s+price\b/i,
  /\bprice\s+(?:guarantee|match)\b/i,
  /\b(?:beste|laagste|goedkoopste|scherpste)\s+prijs\b|\bprijsgarantie\b/i,
  /\b(?:bester|niedrigster|günstigster|billigster|tiefster)\s+preis\b|\bpreisgarantie\b|\btiefstpreis\b/i,
]

const DISCOUNT: readonly RegExp[] = [
  /%\s*(?:off|korting|rabatt|reduziert|ermäßigt)\b/i,
  /\b(?:sale|outlet|clearance|black friday|discount)\b/i,
  /\b(?:korting\w*|kortings\w*|aanbieding\w*|uitverkoop|opruiming|actieprijs|stuntprijs)\b/i,
  /\b(?:rabatt\w*|ausverkauf|schnäppchen|aktionspreis|knallerpreis|sonderpreis|gutschein\w*)\b/i,
  /\b(?:statt|vorher|früher|voorheen|was|instead of)\s*(?:nur\s*)?(?:[€$]\s?\d|\d[\d.,]*\s?(?:€|eur\b))/i,
  /\b(?:jetzt|nu|now)\s+(?:(?:nur|voor|für|only)\s*)?(?:[€$]\s?\d|\d[\d.,]*\s?(?:€|eur\b))/i,
]

/** Reason codes of one text. */
function textReasons(
  text: string,
  locale: Locale,
  field: string,
  opts: { englishMin: number }
): GateReason[] {
  const out: GateReason[] = []
  const t = prepareText(text)
  if (t === null) return [{ code: "text_too_long", field }]
  const add = (code: string) => out.push({ code, field })
  if (looksEnglish(t, locale, opts.englishMin)) add("text_in_english")
  if (BOILERPLATE.some((re) => re.test(t))) add("supplier_boilerplate")
  if (screenClaims(t).some((m) => m.group === "health")) add("claim_health")
  if (BEST_PRICE.some((re) => re.test(t))) add("claim_best_price")
  if (DISCOUNT.some((re) => re.test(t))) add("claim_discount")
  return out
}

// --- The gate ----------------------------------------------------------------

const key = (r: GateReason) => `${r.code}\u0000${r.field ?? ""}`

/**
 * Reasons why this product may not go online in `store`; empty means it may.
 * `inputs` are the store's validation inputs (its market's prices), `facts`
 * the product's Medusa image and parcel data.
 */
export function evaluateContentGate(
  inputs: ValidationInputs,
  facts: ProductContentFacts | null,
  store: Pick<StoreProfile, "market">
): GateReason[] {
  const r: GateReason[] = []

  // Titles and descriptions in both locales, whatever the store's market.
  const bodies: Record<Locale, string> = { "de-DE": "", "nl-NL": "" }
  for (const locale of LOCALES) {
    const row = inputs.content[locale]
    for (const [name, min, english] of [
      ["title", TITLE_MIN_CHARS, 2],
      ["description", DESCRIPTION_MIN_CHARS, 3],
    ] as const) {
      const field = `${locale}.${name}`
      const text = row?.[name]
      if (isBlank(text)) {
        r.push({ code: `${name}_missing`, field })
        continue
      }
      const trimmed = stripInvisible(text as string).trim()
      if (trimmed.length < min) r.push({ code: `${name}_too_short`, field })
      if (name === "description") bodies[locale] = norm(trimmed)
      r.push(...textReasons(trimmed, locale, field, { englishMin: english }))
    }
  }
  if (bodies["de-DE"] && bodies["de-DE"] === bodies["nl-NL"])
    r.push({ code: "description_same_in_both_locales", field: "description" })
  for (const o of inputs.other_texts)
    r.push(
      ...textReasons(o.text, o.locale, `${o.locale}.${o.field}`, {
        englishMin: 3,
      }).filter((x) => x.code !== "text_in_english")
    )

  // Images with alt text.
  if (!facts) {
    r.push({ code: "product_facts_unavailable" })
  } else {
    if (facts.images.length === 0) r.push({ code: "no_images" })
    facts.images.forEach((img, i) => {
      if (
        isBlank(img.alt) ||
        stripInvisible(img.alt as string).trim().length < ALT_MIN_CHARS
      )
        r.push({ code: "image_alt_missing", field: `image:${i}` })
    })
  }

  // Price for this store's market, shipping data per variant.
  if (inputs.variants.length === 0) r.push({ code: "no_variants" })
  for (const v of inputs.variants) {
    const field = `variant:${v.id}`
    const priced = inputs.prices.some(
      (p) =>
        p.variant_id === v.id &&
        p.market === store.market &&
        /^\d+$/.test(p.price.amount_minor) &&
        BigInt(p.price.amount_minor) > 0n
    )
    if (!priced) r.push({ code: "price_missing", field })
    const f = facts?.variants.find((x) => x.id === v.id)
    const pos = (n: number | null | undefined) =>
      typeof n === "number" && Number.isFinite(n) && n > 0
    if (!pos(f?.weight_g)) r.push({ code: "weight_missing", field })
    if (!pos(f?.length_mm) || !pos(f?.width_mm) || !pos(f?.height_mm))
      r.push({ code: "dimensions_missing", field })
  }

  // A GTIN that is given must be valid (an absent one is not a defect here).
  for (const s of inputs.supplier_variants) {
    if (isBlank(s.gtin)) continue
    if (!validateGtin(s.gtin).ok)
      r.push({
        code: "gtin_invalid",
        field: `variant:${s.variant_id ?? s.external_variant_id}`,
      })
  }

  const seen = new Set<string>()
  return r
    .filter((x) => (seen.has(key(x)) ? false : (seen.add(key(x)), true)))
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
}

/** 409 `content_gate_failed` with the reasons the admin sees. */
export const contentGateFailed = (reasons: GateReason[]) =>
  new LaunchError(
    "content_gate_failed",
    409,
    "the product content is not ready to publish; fix the listed reasons",
    { reasons }
  )

/** 409 when the gate itself could not run: fail closed. */
export const contentGateUnavailable = () =>
  new LaunchError(
    "content_gate_unavailable",
    409,
    "the content gate could not read the product; publication is refused"
  )
