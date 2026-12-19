import type { LegalDoc } from "../legal-content/types"
import type { Seller } from "../legal-content/seller"

// Häufige Fragen (DE). B166-01. Nur Regeln, die schon im Code oder in den
// Rechtstexten stehen; jede Frage nennt ihre Quelle. Keine Zusagen zu
// Terminen oder Erstattungen. Entwurf: gleiche rechtliche Prüfung wie lib/legal.
// Anrede "du" wie in den anderen Texten.
export function deFaq(s: Seller): LegalDoc {
  return {
    sections: [
      {
        // Quelle: apps/backend/src/lib/markets/shipping.ts (SHIPPING_RATES de), lib/legal-content/content-de.ts "shipping"
        heading: "Was kostet der Versand?",
        paragraphs: [
          "Wir liefern nur nach Deutschland. Versandkosten: EUR 5,95 inklusive MwSt. Ab einem Bestellwert von EUR 50 (nach Rabatten) ist der Versand kostenlos.",
        ],
      },
      {
        // Quelle: lib/legal-content/seller.ts (LEGAL_DELIVERY_DAYS), content-de.ts "shipping"; shipping.ts: "no delivery promise"
        heading: "Wie lange dauert die Lieferung?",
        paragraphs: [
          `Die Lieferzeit beträgt ${s.deliveryDays} Werktage nach Zahlungseingang. Einen festen Liefertermin können wir nicht zusagen.`,
        ],
      },
      {
        // Quelle: docs/org/reports/PROMPT-009-015/wave-2c-handover.md (signierte Bestelllinks), content-de.ts "cookies" (ac_orders)
        heading: "Wo sehe ich den Status meiner Bestellung?",
        paragraphs: [
          "Nutze den sicheren Link in deiner Bestellbestätigung. Damit siehst du den Status deiner Bestellung, ohne dich anzumelden.",
        ],
      },
      {
        // Quelle: apps/storefront/i18n/de.ts service.cancelIntro, service.outcomes.notCancellable
        heading: "Kann ich meine Bestellung stornieren?",
        paragraphs: [
          "Du kannst auf der Seite Bestellung stornieren eine Stornierung anfragen. Das ist eine Anfrage: Wir prüfen sie und schicken dir das Ergebnis per E-Mail. Ist dein Paket schon unterwegs oder zugestellt, ist eine Stornierung nicht mehr möglich; dann beantragst du eine Rücksendung.",
        ],
      },
      {
        // Quelle: content-de.ts "withdrawal" und "shipping"; apps/backend/src/lib/post-purchase/returns.ts (window_days 14)
        heading: "Wie sende ich etwas zurück?",
        paragraphs: [
          "Du kannst innerhalb von 14 Tagen nach Erhalt ohne Angabe von Gründen widerrufen. Nutze die Seite Bestellung zurücksenden oder schreibe uns eindeutig, dass du widerrufst. Melde eine Rücksendung bitte an, bevor du etwas zurückschickst.",
          `Rücksendeadresse: ${s.returnAddress}. Die unmittelbaren Kosten der Rücksendung trägst du.`,
        ],
      },
      {
        // Quelle: content-de.ts "withdrawal" (Folgen des Widerrufs); service.returnIntro
        heading: "Wann bekomme ich mein Geld zurück?",
        paragraphs: [
          "Bei einem Widerruf erstatten wir alle Zahlungen, einschließlich der Standardlieferkosten, unverzüglich und spätestens binnen 14 Tagen ab Eingang deines Widerrufs, mit demselben Zahlungsmittel. Wir können die Rückzahlung verweigern, bis wir die Waren zurückerhalten haben oder du den Nachweis der Rücksendung erbracht hast. Jede Anfrage prüft ein Mensch; nichts wird automatisch erstattet.",
        ],
      },
      {
        // Quelle: content-de.ts "shipping" (Beschädigte oder falsche Ware)
        heading: "Mein Paket ist beschädigt oder falsch",
        paragraphs: [
          `Melde das bitte schnellstmöglich an ${s.email}, am besten mit Fotos. Deine gesetzlichen Rechte bleiben unberührt.`,
        ],
      },
      {
        // Quelle: content-de.ts "terms" (4. Zahlung) und "privacy"; i18n/de.ts checkout (gesicherte Zahlungsseite von Stripe)
        heading: "Wie kann ich bezahlen?",
        paragraphs: [
          "Du zahlst auf der gesicherten Zahlungsseite von Stripe; die verfügbaren Zahlungsarten siehst du dort. Wir erhalten keine Kartendaten. Alle Preise sind in Euro und enthalten die gesetzliche MwSt.",
        ],
      },
      {
        // Quelle: apps/storefront/i18n/de.ts service.privacyIntro; content-de.ts "privacy" (Speicherdauer); docs/operations/data-retention.md
        heading:
          "Wie bekomme ich Auskunft über meine Daten oder ihre Löschung?",
        paragraphs: [
          "Nutze die Seite Datenschutzanfrage. Wir prüfen zuerst, ob die Anfrage von dir kommt, und schreiben dir danach per E-Mail. Daten, die wir nach Handels- und Steuerrecht aufbewahren müssen (bis zu 10 Jahre), löschen wir nicht früher.",
        ],
      },
      {
        // Quelle: lib/legal-content/seller.ts (LEGAL_SELLER_EMAIL)
        heading: "Wie erreiche ich den Kundenservice?",
        paragraphs: [`Schreibe an ${s.email}.`],
      },
    ],
  }
}
