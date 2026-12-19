import type { ReturnInfo } from "../supplier/contract"

/**
 * Return instructions for a customer (B169-09). Pure helpers; the lookup that
 * finds the supplier of the returned lines lives in the post-purchase
 * workflow, which passes the supplier configs in.
 *
 * The address comes from the supplier's configuration (`return_info`). When it
 * is missing the return still authorises: the customer mail says instructions
 * follow and an ops exception asks an admin to fill the address in.
 */
export const RETURN_INSTRUCTIONS_MISSING = "return_instructions_missing"

export type ReturnInstructions =
  | { status: "known"; addresses: ReturnInfo[]; supplier_ids: string[] }
  | { status: "missing"; supplier_ids: string[] }

/**
 * `suppliers`: the distinct suppliers of the returned lines (empty when none
 * could be found). Known only when every one of them has an address.
 */
export function instructionsFrom(
  suppliers: { id: string; return_info?: ReturnInfo | null }[]
): ReturnInstructions {
  const supplier_ids = suppliers.map((s) => s.id).sort()
  const addresses = suppliers.flatMap((s) =>
    s.return_info ? [s.return_info] : []
  )
  if (suppliers.length === 0 || addresses.length !== suppliers.length)
    return { status: "missing", supplier_ids }
  return { status: "known", addresses, supplier_ids }
}

/** Plain text lines for the e-mail: name, street, postcode and city, country, note. */
export function addressLines(
  info: ReturnInfo,
  ref?: { order?: string | number; return?: string | number }
): string[] {
  const rma = rmaReference(info.rma_reference_pattern, ref)
  return [
    info.name,
    info.address_line1,
    ...(info.address_line2 ? [info.address_line2] : []),
    `${info.postal_code} ${info.city}`,
    info.country_code,
    ...(info.contact ? [info.contact] : []),
    ...(rma ? [rma] : []),
    ...(info.note ? [info.note] : []),
  ]
}

/** Fills `{order}` / `{return}`; null when there is no pattern or a placeholder has no value. */
export function rmaReference(
  pattern: string | undefined,
  ref?: { order?: string | number; return?: string | number }
): string | null {
  if (!pattern) return null
  let ok = true
  const out = pattern.replace(/\{(order|return)\}/g, (_m, k: "order" | "return") => {
    const v = ref?.[k]
    if (v === undefined || v === null || v === "") ok = false
    return String(v ?? "")
  })
  return ok ? out : null
}

/**
 * Neutral customer text per decision reason code. Only these codes produce a
 * reason line; any other code (and every internal note) is left out.
 */
const REJECT_TEXT: Record<string, { nl: string; de: string }> = {
  outside_policy: {
    nl: "De retour valt buiten onze retourvoorwaarden.",
    de: "Die Rücksendung fällt nicht unter unsere Rückgabebedingungen.",
  },
  outside_window: {
    nl: "De retourtermijn is verstreken.",
    de: "Die Rückgabefrist ist abgelaufen.",
  },
  item_not_returnable: {
    nl: "Dit artikel kan niet worden geretourneerd.",
    de: "Dieser Artikel kann nicht zurückgegeben werden.",
  },
  not_received_in_order: {
    nl: "De artikelen horen niet bij deze bestelling.",
    de: "Die Artikel gehören nicht zu dieser Bestellung.",
  },
}

export function rejectionText(
  reason_code: string | null | undefined,
  locale: "nl-NL" | "de-DE" | string
): string | null {
  const t = reason_code ? REJECT_TEXT[reason_code] : undefined
  return t ? (locale === "de-DE" ? t.de : t.nl) : null
}
