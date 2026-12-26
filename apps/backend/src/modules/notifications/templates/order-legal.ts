import {
  SELLER_PLACEHOLDER,
  sellerFromEnv,
} from "../../../lib/invoicing/seller"
import type { EmailLocale } from "./index"

/**
 * B162-04: the legal part of the order confirmation. Art. 8(7) Directive
 * 2011/83/EU (§ 312f(2) BGB, art. 6:230t BW) requires a confirmation of the
 * contract on a durable medium with the Art. 6(1) information, including the
 * withdrawal instructions and the model withdrawal form (Annex I(A) and I(B)).
 * A link to the shop is not a durable medium (CJEU C-49/11), so the text is
 * in the e-mail itself. Wording mirrors apps/storefront/lib/legal-content
 * (withdrawal + withdrawal-form pages); change both together.
 * Self-reviewed against official sources, not by a lawyer.
 */

export type OrderLegalSeller = {
  name: string
  address: string
  email: string
  phone: string
  vatId: string
  returnAddress: string
}

const clean = (v: string | undefined) =>
  (v ?? "")
    .replace(/[\u0000-\u001f<>]/g, " ")
    .trim()
    .slice(0, 300)

/** Seller identity from the same LEGAL_* variables as invoices and the shop. */
export function orderLegalSeller(
  env: NodeJS.ProcessEnv = process.env
): OrderLegalSeller {
  const s = sellerFromEnv(env)
  const address = s.address_lines
    .concat(s.country ? [s.country] : [])
    .join(", ")
  return {
    name: clean(s.name),
    address: clean(address),
    email: clean(s.email) || SELLER_PLACEHOLDER,
    phone: clean(env.LEGAL_SELLER_PHONE),
    vatId: clean(s.vat_id),
    returnAddress: clean(env.LEGAL_RETURN_ADDRESS) || clean(address),
  }
}

export type LegalBlock = { heading: string; paragraphs: string[] }

export function orderLegalBlocks(
  locale: EmailLocale,
  s: OrderLegalSeller
): LegalBlock[] {
  const phone = s.phone
    ? locale === "de-DE"
      ? `, Telefon ${s.phone}`
      : `, telefoon ${s.phone}`
    : ""
  const contact = `${s.name}, ${s.address}, ${locale === "de-DE" ? "E-Mail" : "e-mail"} ${s.email}${phone}`
  if (locale === "de-DE") {
    return [
      {
        heading: "Anbieter",
        paragraphs: [contact, `USt-IdNr.: ${s.vatId}`],
      },
      {
        heading: "Widerrufsbelehrung",
        paragraphs: [
          "Widerrufsrecht: Du hast das Recht, binnen 14 Tagen ohne Angabe von Gründen diesen Vertrag zu widerrufen. Die Widerrufsfrist beträgt 14 Tage ab dem Tag, an dem du oder ein von dir benannter Dritter, der nicht der Beförderer ist, die Waren in Besitz genommen hast bzw. hat. Bei mehreren Waren, die getrennt geliefert werden: ab dem Tag, an dem die letzte Ware in Besitz genommen wurde.",
          `Um dein Widerrufsrecht auszuüben, musst du uns (${contact}) mittels einer eindeutigen Erklärung (z. B. eine E-Mail oder ein mit der Post versandter Brief) über deinen Entschluss, diesen Vertrag zu widerrufen, informieren. Du kannst dafür das unten stehende Muster-Widerrufsformular verwenden, das jedoch nicht vorgeschrieben ist. Du kannst den Widerruf auch online über „Vertrag widerrufen“ unten auf jeder Seite des Shops erklären. Zur Wahrung der Widerrufsfrist reicht es aus, dass du die Mitteilung über die Ausübung des Widerrufsrechts vor Ablauf der Widerrufsfrist absendest.`,
          "Folgen des Widerrufs: Wenn du diesen Vertrag widerrufst, zahlen wir dir alle Zahlungen, die wir von dir erhalten haben, einschließlich der Lieferkosten (mit Ausnahme der zusätzlichen Kosten, die sich daraus ergeben, dass du eine andere Art der Lieferung als die von uns angebotene, günstigste Standardlieferung gewählt hast), unverzüglich und spätestens binnen 14 Tagen ab dem Tag zurück, an dem die Mitteilung über deinen Widerruf bei uns eingegangen ist. Für diese Rückzahlung verwenden wir dasselbe Zahlungsmittel, das du bei der ursprünglichen Transaktion eingesetzt hast, es sei denn, mit dir wurde ausdrücklich etwas anderes vereinbart; in keinem Fall werden dir wegen dieser Rückzahlung Entgelte berechnet. Wir können die Rückzahlung verweigern, bis wir die Waren wieder zurückerhalten haben oder bis du den Nachweis erbracht hast, dass du die Waren zurückgesandt hast, je nachdem, welches der frühere Zeitpunkt ist.",
          `Du hast die Waren unverzüglich und in jedem Fall spätestens binnen 14 Tagen ab dem Tag, an dem du uns über den Widerruf unterrichtest, an ${s.returnAddress} zurückzusenden. Die Frist ist gewahrt, wenn du die Waren vor Ablauf der Frist von 14 Tagen absendest. Du trägst die unmittelbaren Kosten der Rücksendung. Du musst für einen etwaigen Wertverlust der Waren nur aufkommen, wenn dieser Wertverlust auf einen zur Prüfung der Beschaffenheit, Eigenschaften und Funktionsweise der Waren nicht notwendigen Umgang mit ihnen zurückzuführen ist.`,
        ],
      },
      {
        heading: "Muster-Widerrufsformular",
        paragraphs: [
          "(Wenn du den Vertrag widerrufen willst, fülle bitte dieses Formular aus und sende es zurück.)",
          `An: ${s.name}, ${s.address}, ${s.email}`,
          "Hiermit widerrufe(n) ich/wir (*) den von mir/uns (*) abgeschlossenen Vertrag über den Kauf der folgenden Waren (*): …",
          "Bestellt am (*) / erhalten am (*): …",
          "Name des/der Verbraucher(s): …",
          "Anschrift des/der Verbraucher(s): …",
          "Unterschrift des/der Verbraucher(s) (nur bei Mitteilung auf Papier): …",
          "Datum: …",
          "(*) Unzutreffendes streichen.",
        ],
      },
      {
        heading: "Gewährleistung und AGB",
        paragraphs: [
          "Es gilt das gesetzliche Mängelhaftungsrecht. Unsere AGB, Versandbedingungen und Datenschutzerklärung findest du jederzeit über die Links unten auf jeder Seite des Shops.",
        ],
      },
    ]
  }
  return [
    {
      heading: "Verkoper",
      paragraphs: [contact, `Btw-nummer: ${s.vatId}`],
    },
    {
      heading: "Herroepingsrecht",
      paragraphs: [
        "Je hebt het recht om binnen 14 dagen zonder opgave van redenen deze overeenkomst te herroepen. De herroepingstermijn verstrijkt 14 dagen na de dag waarop jij, of een door jou aangewezen derde (niet de vervoerder), de zaken fysiek in bezit krijgt. Bij meerdere zaken in één bestelling die apart worden geleverd: 14 dagen na de dag waarop je de laatste zaak fysiek in bezit krijgt.",
        `Om je herroepingsrecht uit te oefenen, moet je ons (${contact}) via een ondubbelzinnige verklaring (bijvoorbeeld een e-mail of een per post verstuurde brief) op de hoogte stellen van je beslissing de overeenkomst te herroepen. Je kunt daarvoor het modelformulier hieronder gebruiken, maar dat is niet verplicht. Je kunt ook online herroepen via „Overeenkomst herroepen” onderaan elke pagina van de winkel. Om de herroepingstermijn na te leven, volstaat het dat je je mededeling over de uitoefening van het herroepingsrecht verzendt voordat de herroepingstermijn is verstreken.`,
        "Gevolgen van de herroeping: als je de overeenkomst herroept, betalen we alle betalingen die we van je hebben ontvangen, inclusief leveringskosten (met uitzondering van extra kosten doordat je een duurdere leveringswijze dan onze goedkoopste standaardlevering hebt gekozen), onverwijld en uiterlijk 14 dagen nadat we je herroeping hebben ontvangen terug. We betalen terug met hetzelfde betaalmiddel dat je voor de oorspronkelijke transactie hebt gebruikt, tenzij je uitdrukkelijk anders hebt ingestemd; in geen geval worden je voor die terugbetaling kosten in rekening gebracht. We mogen wachten met terugbetalen tot we de zaken hebben teruggekregen of tot je hebt aangetoond dat je de zaken hebt teruggezonden, als dat eerder is.",
        `Stuur de zaken onverwijld en in ieder geval uiterlijk 14 dagen na de dag waarop je ons je herroeping hebt meegedeeld terug naar ${s.returnAddress}. Je bent op tijd als je de zaken terugstuurt voordat de termijn van 14 dagen is verstreken. De directe kosten van terugzending zijn voor jouw rekening. Je bent alleen aansprakelijk voor waardevermindering van de zaken die het gevolg is van een behandeling die verder gaat dan nodig is om de aard, de kenmerken en de werking van de zaken vast te stellen.`,
      ],
    },
    {
      heading: "Modelformulier voor herroeping",
      paragraphs: [
        "(Vul dit formulier alleen in en stuur het terug als je de overeenkomst wilt herroepen.)",
        `Aan: ${s.name}, ${s.address}, ${s.email}`,
        "Ik/Wij (*) deel/delen u hierbij mee dat ik/wij (*) onze overeenkomst betreffende de verkoop van de volgende zaken herroep/herroepen (*): …",
        "Besteld op (*) / ontvangen op (*): …",
        "Naam consument(en): …",
        "Adres consument(en): …",
        "Handtekening consument(en) (alleen bij papieren formulier): …",
        "Datum: …",
        "(*) Doorhalen wat niet van toepassing is.",
      ],
    },
    {
      heading: "Wettelijke garantie en voorwaarden",
      paragraphs: [
        "Je hebt altijd recht op de wettelijke garantie (conformiteit). Onze algemene voorwaarden, verzendvoorwaarden en privacyverklaring vind je altijd via de links onderaan elke pagina van de winkel.",
      ],
    },
  ]
}

/** Marker between the order part and the legal part (tests cut here). */
export const LEGAL_SEPARATOR = "----------------------------------------"
