import type { Locale } from "@/i18n/config"
import { freeShippingAmount, shippingFeeAmount } from "../shipping"
import type { Seller } from "./seller"
import type { LegalDoc } from "./types"

// B119-05: help/FAQ and returns policy (draft, counsel review needed like the
// other legal pages). Amounts come from lib/shipping.ts (D-045), seller values
// from LEGAL_* via readSeller; nothing is hard-coded here.
export function helpDoc(
  locale: Locale,
  slug: "faq" | "returns",
  s: Seller
): LegalDoc {
  const fee = shippingFeeAmount(locale)
  const free = freeShippingAmount(locale)
  return locale === "de" ? de(slug, s, fee, free) : nl(slug, s, fee, free)
}

function nl(
  slug: "faq" | "returns",
  s: Seller,
  fee: string,
  free: string
): LegalDoc {
  if (slug === "faq") {
    return {
      sections: [
        {
          heading: "Levertijd",
          paragraphs: [
            `Wij leveren in Nederland. De levertijd is ${s.deliveryDays} werkdagen na ontvangst van de betaling. Wordt je bestelling verzonden, dan ontvang je een e-mail met een volg-link als de vervoerder die geeft.`,
          ],
        },
        {
          heading: "Verzendkosten",
          paragraphs: [
            `Verzendkosten (incl. btw): EUR ${fee}, gratis vanaf een bestelwaarde van EUR ${free}. Het bedrag zie je in je winkelwagen en bij het afrekenen, voordat je betaalt.`,
          ],
        },
        {
          heading: "Retourneren en herroepen",
          paragraphs: [
            "Je kunt binnen 14 dagen na ontvangst zonder opgave van redenen herroepen. Hoe dat werkt staat op de pagina Retourbeleid en op de pagina Herroepingsrecht.",
          ],
        },
        {
          heading: "Terugbetaling",
          paragraphs: [
            "Na een herroeping betalen wij binnen 14 dagen na ontvangst van je herroeping terug, met hetzelfde betaalmiddel. Wij mogen wachten tot we de zaken terug hebben of je bewijs van terugzending hebt gegeven. Details staan op de pagina Retourbeleid.",
          ],
        },
        {
          heading: "Betalen",
          paragraphs: [
            "Je betaalt online bij het afrekenen met de betaalmethoden die daar worden getoond. De betaling verloopt via onze betaalpartner; wij zien of bewaren je betaalgegevens niet. Na de betaling krijg je een bevestiging per e-mail.",
          ],
        },
        {
          heading: "Contact",
          paragraphs: [
            `Vragen over je bestelling? Mail naar ${s.email}${s.phone !== "[…]" ? ` of bel ${s.phone}` : ""}. Vermeld je bestelnummer.`,
          ],
        },
      ],
    }
  }
  return {
    sections: [
      {
        heading: "Retourtermijn",
        paragraphs: [
          "Je kunt je bestelling binnen 14 dagen na ontvangst zonder opgave van redenen retourneren (herroepen). Stuur de zaken uiterlijk 14 dagen na je herroeping terug.",
        ],
      },
      {
        heading: "Zo retourneer je",
        paragraphs: [
          `Meld je retour eerst via ${s.email}. Stuur daarna de zaken naar: ${s.returnAddress}.`,
        ],
        items: [
          "Vermeld je bestelnummer en welke artikelen je terugstuurt.",
          "Pak de artikelen goed in; bewaar je bewijs van verzending.",
        ],
      },
      {
        heading: "Kosten",
        paragraphs: [
          `De directe kosten van terugzending zijn voor jouw rekening. De oorspronkelijke verzendkosten (EUR ${fee}, gratis vanaf EUR ${free}) betalen wij terug als je alles herroept, met uitzondering van extra kosten voor een andere dan de goedkoopste standaardlevering.`,
        ],
      },
      {
        heading: "Terugbetaling",
        paragraphs: [
          "Wij betalen binnen 14 dagen na ontvangst van je herroeping terug, met hetzelfde betaalmiddel. Wij mogen wachten tot we de zaken terug hebben of je bewijs van terugzending hebt gegeven.",
        ],
      },
      {
        heading: "Uitzonderingen en schade",
        paragraphs: [
          "Voor op maat gemaakte, snel bederfelijke en verzegelde hygiëneproducten (na verbreken van de verzegeling) geldt geen herroepingsrecht. Is iets beschadigd of onjuist geleverd, meld dat zo snel mogelijk met foto's; je wettelijke rechten blijven gelden.",
        ],
      },
    ],
  }
}

function de(
  slug: "faq" | "returns",
  s: Seller,
  fee: string,
  free: string
): LegalDoc {
  if (slug === "faq") {
    return {
      sections: [
        {
          heading: "Lieferzeit",
          paragraphs: [
            `Wir liefern nach Deutschland. Die Lieferzeit beträgt ${s.deliveryDays} Werktage nach Zahlungseingang. Sobald deine Bestellung versendet ist, erhältst du eine E-Mail, mit Sendungslink, wenn der Versanddienstleister einen bereitstellt.`,
          ],
        },
        {
          heading: "Versandkosten",
          paragraphs: [
            `Versandkosten (inkl. MwSt.): EUR ${fee}, kostenlos ab einem Bestellwert von EUR ${free}. Den Betrag siehst du im Warenkorb und an der Kasse, bevor du bezahlst.`,
          ],
        },
        {
          heading: "Rückgabe und Widerruf",
          paragraphs: [
            "Du kannst innerhalb von 14 Tagen nach Erhalt ohne Angabe von Gründen widerrufen. Wie das geht, steht auf der Seite Rückgaberichtlinie und auf der Seite Widerrufsbelehrung.",
          ],
        },
        {
          heading: "Erstattung",
          paragraphs: [
            "Nach einem Widerruf erstatten wir spätestens 14 Tage nach Eingang deines Widerrufs mit demselben Zahlungsmittel. Wir können warten, bis wir die Ware zurückerhalten haben oder du einen Nachweis über die Rücksendung erbracht hast. Details stehen auf der Seite Rückgaberichtlinie.",
          ],
        },
        {
          heading: "Bezahlen",
          paragraphs: [
            "Du bezahlst online an der Kasse mit den dort angezeigten Zahlungsarten. Die Zahlung läuft über unseren Zahlungspartner; wir sehen und speichern deine Zahlungsdaten nicht. Nach der Zahlung erhältst du eine Bestätigung per E-Mail.",
          ],
        },
        {
          heading: "Kontakt",
          paragraphs: [
            `Fragen zu deiner Bestellung? Schreib an ${s.email}${s.phone !== "[…]" ? ` oder ruf an: ${s.phone}` : ""}. Nenne bitte deine Bestellnummer.`,
          ],
        },
      ],
    }
  }
  return {
    sections: [
      {
        heading: "Rückgabefrist",
        paragraphs: [
          "Du kannst deine Bestellung innerhalb von 14 Tagen nach Erhalt ohne Angabe von Gründen zurücksenden (widerrufen). Sende die Ware spätestens 14 Tage nach deinem Widerruf zurück.",
        ],
      },
      {
        heading: "So sendest du zurück",
        paragraphs: [
          `Melde die Rückgabe zuerst per E-Mail an ${s.email}. Sende die Ware danach an: ${s.returnAddress}.`,
        ],
        items: [
          "Nenne deine Bestellnummer und welche Artikel du zurücksendest.",
          "Verpacke die Artikel sorgfältig und bewahre den Versandbeleg auf.",
        ],
      },
      {
        heading: "Kosten",
        paragraphs: [
          `Die unmittelbaren Kosten der Rücksendung trägst du. Die ursprünglichen Versandkosten (EUR ${fee}, kostenlos ab EUR ${free}) erstatten wir, wenn du die gesamte Bestellung widerrufst, außer Mehrkosten für eine andere als die günstigste Standardlieferung.`,
        ],
      },
      {
        heading: "Erstattung",
        paragraphs: [
          "Wir erstatten spätestens 14 Tage nach Eingang deines Widerrufs mit demselben Zahlungsmittel. Wir können warten, bis wir die Ware zurückerhalten haben oder du einen Nachweis über die Rücksendung erbracht hast.",
        ],
      },
      {
        heading: "Ausnahmen und Schäden",
        paragraphs: [
          "Für nach Maß gefertigte, schnell verderbliche und versiegelte Hygieneartikel (nach Entfernen der Versiegelung) gibt es kein Widerrufsrecht. Ist etwas beschädigt oder falsch geliefert, melde es bitte schnell mit Fotos; deine gesetzlichen Rechte bleiben bestehen.",
        ],
      },
    ],
  }
}
