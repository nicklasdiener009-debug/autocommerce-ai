import { sellerFromEnv, type Seller } from "../../../lib/invoicing/seller"

/**
 * B179-08: seller identity footer for every customer mail and the withdrawal
 * information for the order confirmation. Self-review, not legal advice.
 *
 * Sources (UNVERIFIED: wording mirrors the storefront legal pages and the
 * model texts as remembered, not re-checked against the official journals):
 * - Directive 2011/83/EU Art. 6(1)(b)-(c), (h) and Art. 8(7): trader identity,
 *   geographical address and withdrawal information on a durable medium, at
 *   the latest at delivery; Annex I(A) model instructions, Annex I(B) model
 *   withdrawal form.
 * - DE: Art. 246a § 1 Abs. 2 EGBGB with Anlage 1/2 (Muster-Widerrufsbelehrung,
 *   Muster-Widerrufsformular), § 312f Abs. 2 BGB (confirmation on durable medium).
 * - NL: BW 6:230m (information duties incl. model form), 6:230t (confirmation).
 * Mirrors apps/storefront/lib/legal-content/content-{nl,de}.ts "withdrawal" and
 * "withdrawal-form"; change both together.
 *
 * Fail closed: in production (AC_ENVIRONMENT = production) a mail
 * is never rendered without a complete LEGAL_SELLER_* identity, and
 * assertMailSeller() stops server start. Outside production the footer shows
 * the visible "[not configured]" placeholder from sellerFromEnv.
 */

export type MailLegalLocale = "nl-NL" | "de-DE" | "en"

export type MailSeller = Pick<
  Seller,
  "name" | "address_lines" | "country" | "vat_id" | "registration" | "email" | "complete"
>

type Env = Record<string, string | undefined>

/**
 * Real production only (IR-W2-245): keyed on AC_ENVIRONMENT, not NODE_ENV,
 * because staging and e2e run with NODE_ENV=production and must still boot
 * and send mails with the visible placeholder.
 */
export const isProductionEnv = (env: Env = process.env): boolean =>
  env.AC_ENVIRONMENT === "production"

export class MailSellerNotConfiguredError extends Error {
  constructor() {
    super(
      "LEGAL_SELLER_* is incomplete (name, street, postal code, city, VAT id): customer mails are not sent in production"
    )
    this.name = "MailSellerNotConfiguredError"
  }
}

/** Startup check (medusa-config.ts, server start only). */
export function assertMailSeller(env: Env = process.env): void {
  if (!isProductionEnv(env)) return
  if (!sellerFromEnv(env as NodeJS.ProcessEnv).complete)
    throw new MailSellerNotConfiguredError()
}

/** The seller for one render; throws in production when incomplete. */
export function resolveMailSeller(
  seller: MailSeller | undefined,
  env: Env = process.env
): MailSeller {
  const s = seller ?? sellerFromEnv(env as NodeJS.ProcessEnv)
  if (!s.complete && isProductionEnv(env)) throw new MailSellerNotConfiguredError()
  return s
}

const one = (v: string) => v.replace(/[\r\n\t]+/g, " ").trim()

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

const FOOTER = {
  "nl-NL": { seller: "Verkoper", vat: "Btw-nummer", reg: "Registratie", email: "E-mail" },
  "de-DE": { seller: "Verkäufer", vat: "USt-IdNr.", reg: "Registereintrag", email: "E-Mail" },
  en: { seller: "Seller", vat: "VAT ID", reg: "Registration", email: "Email" },
} as const

function address(s: MailSeller): string {
  return one([...s.address_lines, s.country].filter(Boolean).join(", "))
}

/** Plain-text footer lines (start with the "--" separator). */
export function sellerFooterText(
  locale: MailLegalLocale,
  s: MailSeller
): string[] {
  const c = FOOTER[locale] ?? FOOTER.en
  return [
    "--",
    `${c.seller}: ${one(s.name)}, ${address(s)}`,
    `${c.vat}: ${one(s.vat_id)}`,
    ...(s.registration ? [`${c.reg}: ${one(s.registration)}`] : []),
    ...(s.email ? [`${c.email}: ${one(s.email)}`] : []),
  ]
}

export function sellerFooterHtml(locale: MailLegalLocale, s: MailSeller): string {
  const rows = sellerFooterText(locale, s).slice(1).map(esc).join("<br>")
  return `<hr><p style="font-size:12px;color:#555">${rows}</p>`
}

type WCopy = {
  heading: string
  right: string
  how: (contact: string) => string
  effects: string
  formHeading: string
  form: (to: string) => string[]
}

const WITHDRAWAL: Record<MailLegalLocale, WCopy> = {
  "nl-NL": {
    heading: "Herroepingsrecht",
    right:
      "Je hebt het recht om binnen 14 dagen zonder opgave van redenen deze overeenkomst te herroepen. De herroepingstermijn verstrijkt 14 dagen na de dag waarop jij, of een door jou aangewezen derde (niet de vervoerder), de zaken fysiek in bezit krijgt. Bij meerdere zaken die apart worden geleverd: de dag van de laatste zaak.",
    how: (c) =>
      `Om je herroepingsrecht uit te oefenen moet je ons (${c}) met een duidelijke verklaring (bijvoorbeeld een e-mail) op de hoogte stellen van je beslissing. Je bent op tijd als je je verklaring verstuurt voordat de termijn is verstreken. Je mag het modelformulier hieronder gebruiken, maar dat is niet verplicht.`,
    effects:
      "Wij betalen alle betalingen die we van je hebben ontvangen, inclusief de standaard leveringskosten, onverwijld en uiterlijk binnen 14 dagen na ontvangst van je herroeping terug, met hetzelfde betaalmiddel. We mogen wachten met terugbetalen tot we de zaken hebben teruggekregen of je hebt aangetoond dat je ze hebt teruggestuurd. Stuur de zaken onverwijld en uiterlijk binnen 14 dagen na je herroeping terug naar het retouradres op de pagina Herroepingsrecht in onze winkel. De directe kosten van het terugzenden zijn voor jou.",
    formHeading: "Modelformulier voor herroeping",
    form: (to) => [
      "(Vul dit formulier alleen in en stuur het terug als je de overeenkomst wilt herroepen.)",
      `Aan: ${to}`,
      "Ik/Wij (*) deel/delen hierbij mee dat ik/wij (*) onze overeenkomst betreffende de verkoop van de volgende zaken herroep/herroepen (*): …",
      "Besteld op (*) / ontvangen op (*): …",
      "Naam consument(en): …",
      "Adres consument(en): …",
      "Handtekening consument(en) (alleen bij papieren formulier): …",
      "Datum: …",
      "(*) Doorhalen wat niet van toepassing is.",
    ],
  },
  "de-DE": {
    heading: "Widerrufsbelehrung",
    right:
      "Du hast das Recht, binnen 14 Tagen ohne Angabe von Gründen diesen Vertrag zu widerrufen. Die Widerrufsfrist beträgt 14 Tage ab dem Tag, an dem du oder ein von dir benannter Dritter, der nicht der Beförderer ist, die Waren in Besitz genommen hast bzw. hat. Bei mehreren Waren, die getrennt geliefert werden: ab dem Tag der letzten Ware.",
    how: (c) =>
      `Um dein Widerrufsrecht auszuüben, musst du uns (${c}) mittels einer eindeutigen Erklärung (z. B. E-Mail) über deinen Entschluss informieren. Zur Wahrung der Frist reicht es aus, dass du die Mitteilung vor Ablauf der Frist absendest. Du kannst das Muster-Widerrufsformular unten verwenden, das jedoch nicht vorgeschrieben ist.`,
    effects:
      "Wir erstatten alle Zahlungen, einschließlich der Standardlieferkosten, unverzüglich und spätestens binnen 14 Tagen ab Eingang deines Widerrufs, mit demselben Zahlungsmittel. Wir können die Rückzahlung verweigern, bis wir die Waren zurückerhalten haben oder du den Nachweis der Rücksendung erbracht hast. Sende die Waren unverzüglich und spätestens binnen 14 Tagen nach dem Widerruf an die Rücksendeadresse auf der Seite Widerrufsbelehrung in unserem Shop. Du trägst die unmittelbaren Kosten der Rücksendung.",
    formHeading: "Muster-Widerrufsformular",
    form: (to) => [
      "(Wenn du den Vertrag widerrufen willst, fülle dieses Formular aus und sende es zurück.)",
      `An: ${to}`,
      "Hiermit widerrufe(n) ich/wir (*) den von mir/uns (*) abgeschlossenen Vertrag über den Kauf der folgenden Waren (*): …",
      "Bestellt am (*) / erhalten am (*): …",
      "Name des/der Verbraucher(s): …",
      "Anschrift des/der Verbraucher(s): …",
      "Unterschrift des/der Verbraucher(s) (nur bei Mitteilung auf Papier): …",
      "Datum: …",
      "(*) Unzutreffendes streichen.",
    ],
  },
  en: {
    heading: "Right of withdrawal",
    right:
      "You have the right to withdraw from this contract within 14 days without giving any reason. The withdrawal period expires 14 days after the day on which you, or a third party other than the carrier indicated by you, acquire physical possession of the goods. For several goods delivered separately: the day of the last good.",
    how: (c) =>
      `To exercise the right of withdrawal, you must inform us (${c}) of your decision by an unequivocal statement (for example an email). To meet the deadline, it is sufficient to send your communication before the withdrawal period has expired. You may use the model withdrawal form below, but it is not obligatory.`,
    effects:
      "We will reimburse all payments received from you, including the standard delivery costs, without undue delay and at the latest within 14 days from the day we receive your withdrawal, using the same means of payment. We may withhold reimbursement until we have received the goods back or you have supplied evidence of having sent them back. Send the goods back without undue delay and at the latest within 14 days after your withdrawal to the return address on the withdrawal page of our shop. You bear the direct cost of returning the goods.",
    formHeading: "Model withdrawal form",
    form: (to) => [
      "(Complete and return this form only if you wish to withdraw from the contract.)",
      `To: ${to}`,
      "I/We (*) hereby give notice that I/We (*) withdraw from my/our (*) contract of sale of the following goods (*): …",
      "Ordered on (*) / received on (*): …",
      "Name of consumer(s): …",
      "Address of consumer(s): …",
      "Signature of consumer(s) (only if this form is notified on paper): …",
      "Date: …",
      "(*) Delete as appropriate.",
    ],
  },
}

function withdrawalParts(
  locale: MailLegalLocale,
  s: MailSeller,
  supportContact: string
) {
  const w = WITHDRAWAL[locale] ?? WITHDRAWAL.en
  const contactMail = one(s.email || supportContact)
  const contact = `${one(s.name)}, ${address(s)}, ${contactMail}`
  return { w, contact }
}

/** Withdrawal information plus the model form (order confirmation only). */
export function withdrawalText(
  locale: MailLegalLocale,
  s: MailSeller,
  supportContact: string
): string[] {
  const { w, contact } = withdrawalParts(locale, s, supportContact)
  return [
    w.heading,
    w.right,
    w.how(contact),
    w.effects,
    "",
    w.formHeading,
    ...w.form(contact),
  ]
}

export function withdrawalHtml(
  locale: MailLegalLocale,
  s: MailSeller,
  supportContact: string
): string {
  const { w, contact } = withdrawalParts(locale, s, supportContact)
  return `<h2>${esc(w.heading)}</h2>
<p>${esc(w.right)}</p>
<p>${esc(w.how(contact))}</p>
<p>${esc(w.effects)}</p>
<h3>${esc(w.formHeading)}</h3>
<p>${w.form(contact).map(esc).join("<br>")}</p>`
}
