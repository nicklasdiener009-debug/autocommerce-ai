import type { Seller } from "./seller"
import type { LegalPage } from "../legal"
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
              "So kommt die Bestellung zustande: (1) Du legst Artikel in den Warenkorb. (2) An der Kasse gibst du deine Kontakt- und Lieferdaten ein und siehst die Zusammenfassung mit Artikeln, Versandkosten und Gesamtpreis. (3) Mit dem Button „Zahlungspflichtig bestellen“ gibst du deine Bestellung ab. (4) Du bezahlst auf der gesicherten Zahlungsseite von Stripe.",
              "Eingabefehler korrigieren: Bis du auf „Zahlungspflichtig bestellen“ klickst, kannst du alle Eingaben in den Formularfeldern ändern und im Warenkorb Artikel und Mengen anpassen oder entfernen. Fehlerhafte Eingaben zeigen wir dir vor dem Absenden an.",
              "Vertragstext: Wir speichern den Vertragstext (deine Bestelldaten und diese AGB). Die Bestelldaten, unsere Anbieterangaben, die Widerrufsbelehrung und das Muster-Widerrufsformular senden wir dir mit der Bestellbestätigung per E-Mail. Diese AGB kannst du vor und nach der Bestellung jederzeit auf dieser Seite abrufen, speichern und ausdrucken.",
              "Vertragssprache ist Deutsch. Wir haben uns keinem Verhaltenskodex unterworfen.",
            ],
          },
          {
            heading: "4. Zahlung",
            paragraphs: [
              "Du zahlst über die gesicherte Zahlungsseite von Stripe. Die Zahlung ist mit der Bestellung fällig.",
              `Akzeptierte Zahlungsarten: ${s.paymentMethods}.`,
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
            paragraphs: [
              "Es gilt das gesetzliche Mängelhaftungsrecht (Gewährleistung). Für Mängel, die innerhalb von zwei Jahren ab Lieferung auftreten, haften wir nach den gesetzlichen Vorschriften. Melde einen Mangel bitte an die oben genannte E-Mail-Adresse.",
            ],
          },
          {
            heading: "8. Beschwerden",
            paragraphs: [
              `Beschwerden kannst du an ${s.email} oder an unsere Anschrift oben richten. Wir bestätigen den Eingang und antworten dir innerhalb von 14 Tagen.`,
            ],
          },
          {
            heading: "9. Anwendbares Recht",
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
              "Wenn du uns schreibst (Service-Anfragen, Stornierung, Rücksendung, Widerruf, Datenschutzanfragen), verarbeiten wir deine Angaben, um die Anfrage zu bearbeiten und deine Rechte zu erfüllen (lit. b und lit. c).",
              "Beim Aufruf des Shops verarbeitet unser Server technisch notwendige Daten (IP-Adresse, Zeitpunkt, aufgerufene Seite), um den Shop sicher und stabil zu betreiben. Rechtsgrundlage ist unser berechtigtes Interesse an einem sicheren Betrieb (lit. f). Diese Protokolle speichern wir nur so kurz wie nötig.",
              "Die Angaben an der Kasse brauchen wir, um den Vertrag zu schließen und zu erfüllen. Ohne sie können wir deine Bestellung nicht annehmen. Wir treffen keine automatisierten Entscheidungen im Sinne von Art. 22 DSGVO und erstellen kein Profiling.",
            ],
          },
          {
            heading: "Empfänger",
            paragraphs: [
              "Zahlungsdienstleister (Stripe), Versanddienstleister und Lieferanten, die die Ware direkt an dich versenden (nur Name und Lieferadresse), sowie Hosting- und E-Mail-Anbieter als Auftragsverarbeiter. Übermittlungen außerhalb des EWR nur auf Grundlage eines Angemessenheitsbeschlusses der EU-Kommission oder von EU-Standardvertragsklauseln (Art. 45, 46 DSGVO); eine Kopie der Garantien erhältst du auf Anfrage.",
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
              `Du hast Rechte auf Auskunft, Berichtigung, Löschung, Einschränkung, Datenübertragbarkeit und Widerspruch. Schreibe an ${s.email}. Du kannst dich außerdem bei einer Datenschutz-Aufsichtsbehörde beschweren, insbesondere in dem Mitgliedstaat, in dem du wohnst.`,
              "Eine Einwilligung (zum Beispiel für den Newsletter) kannst du jederzeit mit Wirkung für die Zukunft widerrufen; die bis dahin erfolgte Verarbeitung bleibt rechtmäßig.",
              "Widerspruchsrecht: Verarbeiten wir Daten auf Grundlage unseres berechtigten Interesses (lit. f), kannst du aus Gründen, die sich aus deiner besonderen Situation ergeben, jederzeit widersprechen (Art. 21 DSGVO).",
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
              `Um dein Widerrufsrecht auszuüben, musst du uns (${contact}) mittels einer eindeutigen Erklärung (z. B. E-Mail) über deinen Entschluss informieren. Du kannst das Muster-Widerrufsformular auf der gleichnamigen Seite verwenden, das jedoch nicht vorgeschrieben ist. Du kannst den Widerruf auch online über „Vertrag widerrufen“ unten auf jeder Seite erklären; wir bestätigen dir den Eingang dann unverzüglich per E-Mail.`,
              "Zur Wahrung der Widerrufsfrist reicht es aus, dass du die Mitteilung über die Ausübung des Widerrufsrechts vor Ablauf der Widerrufsfrist absendest.",
            ],
          },
          {
            heading: "Folgen des Widerrufs",
            paragraphs: [
              "Wenn du diesen Vertrag widerrufst, zahlen wir dir alle Zahlungen, die wir von dir erhalten haben, einschließlich der Lieferkosten (mit Ausnahme der zusätzlichen Kosten, die sich daraus ergeben, dass du eine andere Art der Lieferung als die von uns angebotene, günstigste Standardlieferung gewählt hast), unverzüglich und spätestens binnen 14 Tagen ab dem Tag zurück, an dem die Mitteilung über deinen Widerruf bei uns eingegangen ist. Für diese Rückzahlung verwenden wir dasselbe Zahlungsmittel, das du bei der ursprünglichen Transaktion eingesetzt hast, es sei denn, mit dir wurde ausdrücklich etwas anderes vereinbart; in keinem Fall werden dir wegen dieser Rückzahlung Entgelte berechnet.",
              "Wir können die Rückzahlung verweigern, bis wir die Waren wieder zurückerhalten haben oder bis du den Nachweis erbracht hast, dass du die Waren zurückgesandt hast, je nachdem, welches der frühere Zeitpunkt ist.",
              `Sende die Waren unverzüglich und in jedem Fall spätestens binnen 14 Tagen ab dem Tag, an dem du uns über den Widerruf unterrichtest, an: ${s.returnAddress}. Die Frist ist gewahrt, wenn du die Waren vor Ablauf der Frist von 14 Tagen absendest. Du trägst die unmittelbaren Kosten der Rücksendung. Für einen Wertverlust haftest du nur, wenn er auf einen Umgang zurückzuführen ist, der zur Prüfung von Beschaffenheit, Eigenschaften und Funktionsweise nicht notwendig war.`,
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
              `Rücksendeadresse: ${s.returnAddress}. Melde eine Rücksendung bitte vorab an ${s.email}; das hilft uns bei der Zuordnung, ist aber keine Voraussetzung für deinen Widerruf.`,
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
              "ac_locale: merkt sich deine Sprach- und Marktwahl (1 Jahr).",
              "ac_orders: merkt sich, welche Bestellungen du in diesem Browser aufgegeben hast (30 Tage).",
              "ac_order_…: zeigt dir den Status deiner eigenen Bestellung (30 Tage).",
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
