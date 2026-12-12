/**
 * Seller (issuer) details from LEGAL_SELLER_* (AG-009-10). Nothing is
 * invented: a missing value shows a visible placeholder on the draft invoice
 * and `complete` is false, so the owner sees what to configure.
 */
export type Seller = {
  key: string
  name: string
  address_lines: string[]
  country: string
  vat_id: string
  registration: string
  email: string
  complete: boolean
}

export const SELLER_PLACEHOLDER = "[not configured]"

export function sellerFromEnv(env: NodeJS.ProcessEnv = process.env): Seller {
  const v = (k: string) => (env[k] ?? "").trim()
  const name = v("LEGAL_SELLER_NAME")
  const street = v("LEGAL_SELLER_STREET")
  const postal = v("LEGAL_SELLER_POSTAL_CODE")
  const city = v("LEGAL_SELLER_CITY")
  const country = v("LEGAL_SELLER_COUNTRY")
  const vat = v("LEGAL_SELLER_VAT_ID")
  const reg = v("LEGAL_SELLER_REGISTRATION")
  const email = v("LEGAL_SELLER_EMAIL")
  const key = v("LEGAL_SELLER_KEY") || "default"
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) {
    throw new Error("LEGAL_SELLER_KEY must match [A-Za-z0-9_-]{1,64}")
  }
  const lines = [street, [postal, city].filter(Boolean).join(" ")].filter(
    Boolean
  )
  return {
    key,
    name: name || SELLER_PLACEHOLDER,
    address_lines: lines.length ? lines : [SELLER_PLACEHOLDER],
    country,
    vat_id: vat || SELLER_PLACEHOLDER,
    registration: reg,
    email,
    complete: Boolean(name && street && postal && city && vat),
  }
}
