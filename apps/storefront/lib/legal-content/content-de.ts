import type { Seller } from "./seller"
import type { LegalPage } from "../legal"
import { helpDoc } from "./help"
import type { LegalDoc } from "./types"

// Entwurf (draft): Prüfung durch einen Anwalt erforderlich vor jedem echten Verkauf.
// Anrede "du" (offene Eigentümerentscheidung); Umstellung auf "Sie": nur in dieser Datei.
export function deDoc(slug: LegalPage, s: Seller): LegalDoc {
  const contact = `${s.name}, ${s.address}, E-Mail ${s.email}, Telefon ${s.phone}`
  switch (slug) {
    case "imprint":
      return {
        sections: [
          {
            heading: "Angaben gemäß § 5 DDG",
            paragraphs: [s.name, s.address],
            items: [
              `E-Mail: ${s.email}`,
              `Telefon: ${s.phone}`,
              `Umsatzsteuer-Identifikationsnummer: ${s.vatId}`,
            ],
          },
          {
            heading: "Vertretungsberechtigt",
            paragraphs: [s.representative],
          },
          {
            heading: "Registereintrag",
            paragraphs: [s.register],
          },
        ],
      }
    case "terms":
      return {
        sections: [
          {
            heading: "1. Geltungsbereich",
            paragraphs: [
              `Diese AGB gelten für alle Bestellungen in diesem Onlineshop. Verkäufer: ${contact}.`,
              "Abweichende Bedingungen des Kunden gelten nicht.",
            ],
          },
          {
            heading: "2. Angebot und Preise",
            paragraphs: [
              "Alle Preise verstehen sich in Euro einschließlich gesetzlicher Umsatzsteuer. Versandkosten werden vor der Bestellung angezeigt.",
            ],
          },
          {
            heading: "3. Vertragsschluss",
            paragraphs: [
              "Mit dem Abschluss der Bestellung gibst du ein verbindliches Angebot ab. Den Eingang bestätigen wir per E-Mail. Der Vertrag kommt zustande, wenn wir die Bestellung annehmen oder die Ware versenden.",
            ],
          },
          {
            heading: "4. Zahlung",
            paragraphs: [
              "Du zahlst über die gesicherte Zahlungsseite von Stripe. Die Zahlung ist mit der Bestellung fällig.",
            ],
          },
          {
            heading: "5. Lieferung",
            paragraphs: [
              "Liefergebiet, Kosten und Lieferzeit stehen auf der Seite Versand und Rückgabe.",
            ],
          },
          {
            heading: "6. Widerrufsrecht",
            paragraphs: [
              "Als Verbraucher kannst du den Vertrag innerhalb von 14 Tagen ohne Angabe von Gründen widerrufen. Siehe die Seite Widerrufsbelehrung mit Muster-Widerrufsformular.",
            ],
          },
          {
            heading: "7. Mängelhaftung",
            paragraphs: ["Es gelten die gesetzlichen Mängelhaftungsrechte."],
          },
          {
            heading: "8. Anwendbares Recht",
            paragraphs: [
              "Es gilt deutsches Recht. Zwingende Verbraucherschutzvorschriften des Staates, in dem du lebst, bleiben unberührt.",
            ],
          },
        ],
      }
    case "privacy":
      return {
        sections: [
          {
            heading: "Verantwortlicher",
            paragraphs: [contact],
          },
          {
            heading: "Welche Daten wir verarbeiten und warum",
            paragraphs: [
              "Bei einer Bestellung verarbeiten wir Name, E-Mail-Adresse, Liefer- und Rechnungsadresse und die Bestelldaten. Rechtsgrundlage: Vertragserfüllung (Art. 6 Abs. 1 lit. b DSGVO) und gesetzliche Aufbewahrungspflichten (lit. c).",
              "Eine Newsletter-Anmeldung verarbeiten wir nur mit deiner Einwilligung (lit. a) im Double-Opt-in-Verfahren. Du kannst dich jederzeit abmelden.",
              "Zahlungsdaten verarbeitet Stripe; wir erhalten keine Kartendaten.",
            ],
          },
          {
            heading: "Empfänger",
            paragraphs: [
              "Zahlungsdienstleister (Stripe), Versanddienstleister sowie Hosting- und E-Mail-Anbieter als Auftragsverarbeiter. Übermittlungen außerhalb des EWR nur mit geeigneten Garantien.",
            ],
          },
          {
            heading: "Speicherdauer",
            paragraphs: [
              "Bestelldaten speichern wir so lange, wie das Handels- und Steuerrecht es verlangt (bis zu 10 Jahre), andere Daten nicht länger als nötig.",
            ],
          },
          {
            heading: "Deine Rechte",
            paragraphs: [
              `Du hast Rechte auf Auskunft, Berichtigung, Löschung, Einschränkung, Datenübertragbarkeit und Widerspruch. Schreibe an ${s.email}. Du kannst dich außerdem bei einer Datenschutz-Aufsichtsbehörde beschweren.`,
            ],
          },
        ],
      }
    case "withdrawal":
      return {
        sections: [
          {
            heading: "Widerrufsbelehrung",
            paragraphs: [
              "Du hast das Recht, binnen 14 Tagen ohne Angabe von Gründen diesen Vertrag zu widerrufen.",
              "Die Widerrufsfrist beträgt 14 Tage ab dem Tag, an dem du oder ein von dir benannter Dritter, der nicht der Beförderer ist, die Waren in Besitz genommen hast bzw. hat. Bei mehreren Waren, die getrennt geliefert werden: ab dem Tag der letzten Ware.",
              `Um dein Widerrufsrecht auszuüben, musst du uns (${contact}) mittels einer eindeutigen Erklärung (z. B. E-Mail) über deinen Entschluss informieren. Du kannst das Muster-Widerrufsformular auf der gleichnamigen Seite verwenden, das jedoch nicht vorgeschrieben ist.`,
            ],
          },
          {
            heading: "Folgen des Widerrufs",
            paragraphs: [
              "Wir erstatten alle Zahlungen, einschließlich der Standardlieferkosten, unverzüglich und spätestens binnen 14 Tagen ab Eingang deines Widerrufs, mit demselben Zahlungsmittel. Wir können die Rückzahlung verweigern, bis wir die Waren zurückerhalten haben oder du den Nachweis der Rücksendung erbracht hast.",
              `Sende die Waren unverzüglich und spätestens binnen 14 Tagen nach dem Widerruf an: ${s.returnAddress}. Du trägst die unmittelbaren Kosten der Rücksendung. Für einen Wertverlust haftest du nur, wenn er auf einen Umgang zurückzuführen ist, der zur Prüfung von Beschaffenheit, Eigenschaften und Funktionsweise nicht notwendig war.`,
            ],
          },
          {
            heading: "Ausschluss des Widerrufsrechts",
            paragraphs: [
              "Das Widerrufsrecht besteht u. a. nicht bei Waren, die nach Kundenspezifikation angefertigt wurden, schnell verderblichen Waren und versiegelten Waren, die aus Gründen des Gesundheitsschutzes oder der Hygiene nach Entsiegelung nicht zurückgegeben werden können.",
            ],
          },
        ],
      }
    case "withdrawal-form":
      return {
        sections: [
          {
            heading: "Muster-Widerrufsformular",
            paragraphs: [
              "(Wenn du den Vertrag widerrufen willst, fülle dieses Formular aus und sende es zurück.)",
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
        ],
      }
    case "faq":
    case "returns":
      return helpDoc("de", slug, s)
    case "shipping":
      return {
        sections: [
          {
            heading: "Versand",
            paragraphs: [
              "Wir liefern nur nach Deutschland. Versandkosten (inkl. MwSt.): EUR 5,95, kostenlos ab einem Bestellwert von EUR 50.",
              `Lieferzeit: ${s.deliveryDays} Werktage nach Zahlungseingang.`,
            ],
          },
          {
            heading: "Rückgabe",
            paragraphs: [
              "Du kannst die Ware innerhalb von 14 Tagen nach Erhalt zurückgeben, siehe Widerrufsbelehrung. Die unmittelbaren Kosten der Rücksendung trägst du.",
              `Rücksendeadresse: ${s.returnAddress}. Melde eine Rücksendung bitte vorab an ${s.email}.`,
            ],
          },
          {
            heading: "Beschädigte oder falsche Ware",
            paragraphs: [
              `Melde das bitte schnellstmöglich an ${s.email}, am besten mit Fotos. Deine gesetzlichen Rechte bleiben unberührt.`,
            ],
          },
        ],
      }
    case "cookies":
      return {
        sections: [
          {
            heading: "Welche Cookies wir verwenden",
            paragraphs: [
              "Dieser Shop verwendet nur unbedingt erforderliche Cookies (§ 25 Abs. 2 TDDDG). Es gibt keine Tracking-, Analyse- oder Werbe-Cookies, daher ist keine Einwilligung und kein Cookie-Banner nötig.",
            ],
            items: [
              "ac_cart: merkt sich deinen Warenkorb (30 Tage).",
              "ac_locale: merkt sich deine Sprach- und Marktwahl.",
              "ac_orders: merkt sich, welche Bestellungen du in diesem Browser aufgegeben hast.",
              "ac_order_…: zeigt dir den Status deiner eigenen Bestellung.",
            ],
          },
          {
            heading: "Zahlungsseite",
            paragraphs: [
              "Auf der Zahlungsseite von Stripe gelten die Cookies und die Datenschutzhinweise von Stripe.",
            ],
          },
        ],
      }
  }
}
