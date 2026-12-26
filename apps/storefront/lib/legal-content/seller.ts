// Seller identity for the legal pages. Read from LEGAL_SELLER_* environment
// variables at request time; nothing real is committed. Unset values render as
// a visible placeholder so a draft can never pass for a finished page.

export type Seller = {
  name: string
  address: string
  email: string
  phone: string
  kvk: string
  register: string
  vatId: string
  representative: string
  returnAddress: string
  /** Delivery time in working days (shipping page). */
  deliveryDays: string
  /** Accepted payment methods, as enabled in Stripe (§ 312j(1) BGB). */
  paymentMethods: string
  /** True while at least one required field is still a placeholder. */
  incomplete: boolean
}

export const PLACEHOLDER = "[…]"

const FIELDS = {
  name: "LEGAL_SELLER_NAME",
  address: "LEGAL_SELLER_ADDRESS",
  email: "LEGAL_SELLER_EMAIL",
  phone: "LEGAL_SELLER_PHONE",
  kvk: "LEGAL_SELLER_KVK",
  register: "LEGAL_SELLER_REGISTER",
  vatId: "LEGAL_SELLER_VAT_ID",
  representative: "LEGAL_SELLER_REPRESENTATIVE",
  returnAddress: "LEGAL_RETURN_ADDRESS",
  deliveryDays: "LEGAL_DELIVERY_DAYS",
  paymentMethods: "LEGAL_PAYMENT_METHODS",
} as const

const REQUIRED: (keyof typeof FIELDS)[] = [
  "name",
  "address",
  "email",
  "deliveryDays",
  "paymentMethods",
]

// Control characters and angle brackets never belong in these values.
function clean(value: string | undefined): string {
  return (value ?? "")
    .replace(/[\u0000-\u001f<>]/g, " ")
    .trim()
    .slice(0, 300)
}

export function readSeller(
  env: Record<string, string | undefined> = process.env
): Seller {
  const out = {} as Record<keyof typeof FIELDS, string>
  for (const [key, name] of Object.entries(FIELDS)) {
    out[key as keyof typeof FIELDS] = clean(env[name]) || PLACEHOLDER
  }
  // The backend invoices read the same seller from LEGAL_SELLER_STREET,
  // _POSTAL_CODE, _CITY, _COUNTRY and _REGISTRATION (B175-02). Use them when
  // the page-specific variables are unset, so one configuration cannot leave
  // the pages and the invoices showing different or missing seller data.
  if (out.address === PLACEHOLDER) {
    const street = clean(env.LEGAL_SELLER_STREET)
    const city = [
      clean(env.LEGAL_SELLER_POSTAL_CODE),
      clean(env.LEGAL_SELLER_CITY),
    ]
      .filter(Boolean)
      .join(" ")
    const composed = [street, city, clean(env.LEGAL_SELLER_COUNTRY)]
      .filter(Boolean)
      .join(", ")
    if (street && city) out.address = composed
  }
  if (out.register === PLACEHOLDER) {
    out.register = clean(env.LEGAL_SELLER_REGISTRATION) || PLACEHOLDER
  }
  const incomplete = REQUIRED.some((key) => out[key] === PLACEHOLDER)
  // Returns go to the seller's address unless a separate one is set.
  if (out.returnAddress === PLACEHOLDER && out.address !== PLACEHOLDER) {
    out.returnAddress = out.address
  }
  return { ...out, incomplete }
}
