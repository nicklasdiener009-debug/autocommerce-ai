import {
  escapeHtml,
  formatMoney,
  type EmailLocale,
  type Rendered,
  type RenderOptions,
} from "./index"

/**
 * AG-013-11: customer e-mails beyond order confirmation (shipped, cancelled,
 * refund, return received/approved/rejected, newsletter double opt-in,
 * privacy request completed). nl/de, "du" form. First-draft wording; review by
 * a native speaker is an owner task. Template only: no send path is wired here
 * (see docs/architecture/order-notifications.md for the dispatch rules).
 * Only the newsletter confirmation is marketing-related, and it carries no
 * unsubscribe link because nothing is subscribed until the link is clicked.
 */

export const ORDER_SHIPPED = "order-shipped"
export const ORDER_CANCELLED = "order-cancelled"
export const REFUND_ISSUED = "refund-issued"
export const RETURN_RECEIVED = "return-received"
export const RETURN_APPROVED = "return-approved"
export const RETURN_REJECTED = "return-rejected"
export const NEWSLETTER_CONFIRM = "newsletter-confirm"
export const PRIVACY_COMPLETED = "privacy-completed"
/** B162-04a: acknowledgement of an online withdrawal (§ 356a(4) BGB, Art. 11a(3) CRD). */
export const WITHDRAWAL_RECEIVED = "withdrawal-received"

export const CUSTOMER_TEMPLATES = [
  ORDER_SHIPPED,
  ORDER_CANCELLED,
  REFUND_ISSUED,
  RETURN_RECEIVED,
  RETURN_APPROVED,
  RETURN_REJECTED,
  NEWSLETTER_CONFIRM,
  PRIVACY_COMPLETED,
  WITHDRAWAL_RECEIVED,
] as const

export type CustomerEmailData = {
  locale: EmailLocale
  /** Store name; falls back to a placeholder when the profile has none. */
  store_name?: string | null
  display_id?: number | string
  currency_code?: string
  /** Refund amount in major units of currency_code. */
  amount?: number
  carrier?: string | null
  tracking_url?: string | null
  /** Signed order-status link (AG-016-05); https only. */
  status_url?: string | null
  /** Short reason shown for a rejected return. */
  reason?: string | null
  /** Newsletter confirmation link (https only). */
  confirm_url?: string
  reference?: string
  /** Online withdrawal statement as submitted (B162-04a). */
  withdrawal?: {
    name: string
    /** ISO time the statement was received. */
    received_at: string
    /** "2 x Product (Variant)" per withdrawn line. */
    items: string[]
    return_address: string
  }
}

type Copy = {
  subject: string
  heading: string
  lines: string[]
  action?: string
}

const STORE_FALLBACK = "[Store name]"

function copyFor(
  t: string,
  l: EmailLocale,
  ref: string,
  money: string,
  d: CustomerEmailData
): Copy {
  const nl = l === "nl-NL"
  const carrier = d.carrier ? ` (${d.carrier})` : ""
  switch (t) {
    case ORDER_SHIPPED:
      return nl
        ? {
            subject: `Je bestelling ${ref} is verzonden`,
            heading: "Je bestelling is onderweg",
            lines: [`Goed nieuws: bestelling ${ref} is verzonden${carrier}.`],
            action: "Volg je pakket",
          }
        : {
            subject: `Deine Bestellung ${ref} wurde versandt`,
            heading: "Deine Bestellung ist unterwegs",
            lines: [
              `Gute Neuigkeiten: Bestellung ${ref} wurde versandt${carrier}.`,
            ],
            action: "Sendung verfolgen",
          }
    case ORDER_CANCELLED:
      return nl
        ? {
            subject: `Je bestelling ${ref} is geannuleerd`,
            heading: "Bestelling geannuleerd",
            lines: [
              `Bestelling ${ref} is geannuleerd.`,
              "Als er al is betaald, ontvang je daarover een apart bericht over de terugbetaling.",
            ],
          }
        : {
            subject: `Deine Bestellung ${ref} wurde storniert`,
            heading: "Bestellung storniert",
            lines: [
              `Bestellung ${ref} wurde storniert.`,
              "Falls bereits bezahlt wurde, erhältst du eine separate Nachricht zur Erstattung.",
            ],
          }
    case REFUND_ISSUED:
      return nl
        ? {
            subject: `Terugbetaling voor bestelling ${ref}`,
            heading: "Je terugbetaling is gestart",
            lines: [
              `We hebben ${money} terugbetaald voor bestelling ${ref}.`,
              "Het kan een aantal werkdagen duren voordat het bedrag op je rekening staat.",
            ],
          }
        : {
            subject: `Erstattung für Bestellung ${ref}`,
            heading: "Deine Erstattung wurde veranlasst",
            lines: [
              `Wir haben ${money} für Bestellung ${ref} erstattet.`,
              "Es kann einige Werktage dauern, bis der Betrag auf deinem Konto erscheint.",
            ],
          }
    case RETURN_RECEIVED:
      return nl
        ? {
            subject: `We hebben je retour ontvangen (${ref})`,
            heading: "Retour ontvangen",
            lines: [
              `We hebben de teruggestuurde artikelen van bestelling ${ref} ontvangen en controleren ze.`,
              "Na de controle betalen we het bedrag voor de teruggestuurde artikelen terug. Daarover ontvang je een apart bericht.",
            ],
          }
        : {
            subject: `Deine Rücksendung ist bei uns eingegangen (${ref})`,
            heading: "Rücksendung erhalten",
            lines: [
              `Wir haben die zurückgesendeten Artikel zu Bestellung ${ref} erhalten und prüfen sie.`,
              "Nach der Prüfung erstatten wir den Betrag für die zurückgesendeten Artikel. Dazu erhältst du eine separate Nachricht.",
            ],
          }
    case RETURN_APPROVED:
      return nl
        ? {
            subject: `Je retour is goedgekeurd (${ref})`,
            heading: "Retour goedgekeurd",
            lines: [
              `Je retour voor bestelling ${ref} is goedgekeurd.`,
              "De stappen voor het terugsturen sturen we je in een apart bericht.",
            ],
          }
        : {
            subject: `Deine Rücksendung wurde genehmigt (${ref})`,
            heading: "Rücksendung genehmigt",
            lines: [
              `Deine Rücksendung zu Bestellung ${ref} wurde genehmigt.`,
              "Die nächsten Schritte für den Rückversand senden wir dir separat.",
            ],
          }
    case RETURN_REJECTED:
      return nl
        ? {
            subject: `Over je retouraanvraag (${ref})`,
            heading: "Retour niet goedgekeurd",
            lines: [
              `We kunnen je retouraanvraag voor bestelling ${ref} helaas niet goedkeuren.`,
              ...(d.reason ? [`Reden: ${d.reason}`] : []),
              "Denk je dat dit niet klopt? Neem dan contact met ons op.",
            ],
          }
        : {
            subject: `Zu deiner Rücksendeanfrage (${ref})`,
            heading: "Rücksendung nicht genehmigt",
            lines: [
              `Wir können deine Rücksendeanfrage zu Bestellung ${ref} leider nicht genehmigen.`,
              ...(d.reason ? [`Grund: ${d.reason}`] : []),
              "Siehst du das anders? Dann melde dich bei uns.",
            ],
          }
    case NEWSLETTER_CONFIRM:
      return nl
        ? {
            subject: "Bevestig je inschrijving voor de nieuwsbrief",
            heading: "Bevestig je inschrijving",
            lines: [
              "Klik op de link om je inschrijving voor onze nieuwsbrief te bevestigen.",
              "Heb je je niet aangemeld? Negeer dit bericht, dan gebeurt er niets.",
            ],
            action: "Inschrijving bevestigen",
          }
        : {
            subject: "Bestätige deine Newsletter-Anmeldung",
            heading: "Anmeldung bestätigen",
            lines: [
              "Klicke auf den Link, um deine Anmeldung zu unserem Newsletter zu bestätigen.",
              "Du hast dich nicht angemeldet? Ignoriere diese Nachricht, dann passiert nichts.",
            ],
            action: "Anmeldung bestätigen",
          }
    case WITHDRAWAL_RECEIVED: {
      const w = d.withdrawal
      const at = w ? receivedAt(w.received_at, l) : ""
      const items = w?.items.length
        ? w.items.join("; ")
        : nl
          ? "alle zaken"
          : "alle Waren"
      return nl
        ? {
            subject: `Ontvangstbevestiging van je herroeping (${ref})`,
            heading: "We hebben je herroeping ontvangen",
            lines: [
              `Ontvangen op: ${at}.`,
              `Inhoud van je herroeping: ${w?.name ?? ""} herroept de overeenkomst voor bestelling ${ref} betreffende: ${items}.`,
              `Stuur de zaken uiterlijk 14 dagen na vandaag terug naar: ${w?.return_address ?? ""}. Je bent op tijd als je ze binnen die termijn verstuurt.`,
              "We betalen je uiterlijk 14 dagen na ontvangst van je herroeping terug, met hetzelfde betaalmiddel. We mogen wachten tot we de zaken terug hebben of je bewijs van verzending hebt gestuurd.",
              "Bewaar deze e-mail als bewijs van je herroeping.",
            ],
          }
        : {
            subject: `Eingangsbestätigung deines Widerrufs (${ref})`,
            heading: "Wir haben deinen Widerruf erhalten",
            lines: [
              `Eingegangen am: ${at}.`,
              `Inhalt deines Widerrufs: ${w?.name ?? ""} widerruft den Vertrag zur Bestellung ${ref} über: ${items}.`,
              `Sende die Waren spätestens binnen 14 Tagen ab heute an: ${w?.return_address ?? ""}. Die Frist ist gewahrt, wenn du sie vor Ablauf absendest.`,
              "Wir erstatten dir alle Zahlungen spätestens binnen 14 Tagen ab Eingang deines Widerrufs, mit demselben Zahlungsmittel. Wir können die Rückzahlung verweigern, bis wir die Waren zurückerhalten haben oder du die Rücksendung nachgewiesen hast.",
              "Bewahre diese E-Mail als Nachweis deines Widerrufs auf.",
            ],
          }
    }
    default:
      return nl
        ? {
            subject: `Je privacyverzoek is afgehandeld (${ref})`,
            heading: "Privacyverzoek afgehandeld",
            lines: [
              `We hebben je privacyverzoek ${ref} afgehandeld.`,
              "Heb je vragen over de uitkomst? Antwoord dan op dit bericht of neem contact met ons op.",
            ],
          }
        : {
            subject: `Deine Datenschutzanfrage wurde bearbeitet (${ref})`,
            heading: "Datenschutzanfrage bearbeitet",
            lines: [
              `Wir haben deine Datenschutzanfrage ${ref} bearbeitet.`,
              "Fragen zum Ergebnis? Antworte auf diese Nachricht oder kontaktiere uns.",
            ],
          }
  }
}

/** Receipt time in the shop's time zone, e.g. "19.12.2026, 04:01 MEZ". */
function receivedAt(iso: string, l: EmailLocale): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ""
  return new Intl.DateTimeFormat(l, {
    dateStyle: "long",
    timeStyle: "long",
    timeZone: l === "de-DE" ? "Europe/Berlin" : "Europe/Amsterdam",
  }).format(d)
}

function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim()
}

function safeHttps(u: string | null | undefined): string | null {
  if (!u) return null
  try {
    const p = new URL(u)
    return p.protocol === "https:" ? p.toString() : null
  } catch {
    return null
  }
}

export function renderCustomerEmail(
  template: string,
  d: CustomerEmailData,
  opts: RenderOptions
): Rendered {
  const l: EmailLocale = d.locale === "de-DE" ? "de-DE" : "nl-NL"
  const env = oneLine(opts.envLabel || "") || "TEST"
  const store = oneLine(d.store_name || "") || STORE_FALLBACK
  const ref =
    template === PRIVACY_COMPLETED
      ? String(d.reference ?? "")
      : d.display_id !== undefined
        ? `#${d.display_id}`
        : ""
  const money =
    d.amount !== undefined && d.currency_code
      ? formatMoney(d.amount, d.currency_code, l)
      : ""
  const c = copyFor(template, l, oneLine(ref), money, d)
  const url = safeHttps(
    template === NEWSLETTER_CONFIRM ? d.confirm_url : d.tracking_url
  )
  const statusUrl = template === ORDER_SHIPPED ? safeHttps(d.status_url) : null
  const statusLabel =
    l === "nl-NL" ? "Bekijk je bestelling" : "Bestellung ansehen"
  const support = l === "nl-NL" ? "Vragen?" : "Fragen?"
  const lines = c.lines.map(oneLine)

  const text = [
    c.heading,
    "",
    ...lines,
    ...(c.action && url ? ["", `${c.action}: ${url}`] : []),
    ...(statusUrl ? ["", `${statusLabel}: ${statusUrl}`] : []),
    "",
    `${support} ${opts.supportContact}`,
    store,
  ].join("\n")

  const e = escapeHtml
  const html = `<!doctype html><html lang="${l.slice(0, 2)}"><body style="font-family:sans-serif;color:#111">
<h1>${e(c.heading)}</h1>
${lines.map((x) => `<p>${e(x)}</p>`).join("\n")}
${c.action && url ? `<p><a href="${e(url)}">${e(c.action)}</a></p>` : ""}
${statusUrl ? `<p><a href="${e(statusUrl)}">${e(statusLabel)}</a></p>` : ""}
<p>${e(support)} ${e(opts.supportContact)}</p>
<p>${e(store)}</p>
</body></html>`
  return { subject: oneLine(`[${env}] ${c.subject}`), text, html }
}
