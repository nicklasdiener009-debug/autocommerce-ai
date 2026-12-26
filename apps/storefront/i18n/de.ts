// German (de-DE) storefront strings.
// review: needed (hand-written for PROMPT-002; no native-speaker review recorded yet)
import type { Dictionary } from "./types"

export const de: Dictionary = {
  meta: {
    siteName: "AutoCommerce Demo",
    homeTitle: "AutoCommerce Demo – Deutschland",
    homeDescription:
      "Demoshop von AutoCommerce. Keine echten Bestellungen, nur Testzahlungen.",
    cartTitle: "Warenkorb",
    checkoutTitle: "Kasse",
    orderTitle: "Deine Bestellung",
    cancelTitle: "Bestellung stornieren",
    returnTitle: "Bestellung zurücksenden",
    privacyTitle: "Datenschutzanfrage",
    withdrawTitle: "Vertrag widerrufen",
  },
  chooser: {
    title: "Wähle deinen Shop",
    intro: "Preise in Euro, Lieferung nur innerhalb des gewählten Landes.",
    enter: "Zum Shop für Deutschland",
    market: "Deutschland · Deutsch",
    suggested: "Vorgeschlagen anhand deiner Browsersprache",
  },
  banner: {
    text: "Demoshop: Es werden keine echten Bestellungen bearbeitet und nur Testzahlungen akzeptiert.",
  },
  legal: {
    imprint: "Impressum",
    privacy: "Datenschutzerklärung",
    terms: "Allgemeine Geschäftsbedingungen",
    withdrawal: "Widerrufsbelehrung",
    orderWithObligation: "Zahlungspflichtig bestellen",
    shipping: "Versand und Rückgabe",
    cookies: "Cookies",
    draftNote:
      "[PLATZHALTER] Entwurf: Dieser Text wurde noch nicht anwaltlich geprüft und gilt nicht für echte Verkäufe.",
    sellerIncompleteNote:
      "Achtung: Die Verkäuferangaben sind noch nicht ausgefüllt; Werte wie […] sind Platzhalter.",
    withdrawalFormLink: "Muster-Widerrufsformular",
    checkoutIntro: "Bitte lies vor deiner Bestellung:",
    checkoutPricesNote:
      "Alle Preise inklusive MwSt. Die Versandkosten siehst du in der Zusammenfassung, bevor du bestellst.",
    checkoutWithdrawalNote:
      "Informationen zu deinem Widerrufsrecht findest du in der Widerrufsbelehrung. Dort gibt es auch das Muster-Widerrufsformular.",
    checkoutLinksIntro: "Rechtliche Informationen",
    pageBack: "Zurück zum Shop",
  },
  nav: {
    skipToContent: "Zum Inhalt springen",
    primary: "Hauptmenü",
    home: "Shop",
    cart: "Warenkorb",
    language: "Sprache und Land",
    languageCurrent: "Deutsch (Deutschland)",
    switchTo: "Wechseln zu {language}",
    ownLanguageName: "Deutsch",
  },
  footer: {
    demoNote:
      "Dies ist ein Demoshop. Die Produkte sind fiktiv und es wird nichts versendet.",
    pricesNote: "Alle Preise in Euro, inklusive MwSt. (Testkonfiguration).",
    serviceNav: "Kundenservice",
    cancelLink: "Bestellung stornieren",
    returnLink: "Bestellung zurücksenden",
    privacyLink: "Datenschutzanfrage",
    withdrawLink: "Vertrag widerrufen",
  },
  newsletterSignup: {
    heading: "Newsletter",
    label: "E-Mail-Adresse",
    hint: "Wir schicken dir zuerst eine E-Mail, um deine Anmeldung zu bestätigen.",
    submit: "Anmelden",
    submitting: "Anmeldung läuft…",
    received:
      "Anfrage erhalten. Wir schicken dir eine E-Mail, um deine Anmeldung zu bestätigen.",
    invalid: "Bitte gib eine gültige E-Mail-Adresse ein.",
    rateLimited:
      "Zu viele Versuche. Bitte warte einen Moment und versuche es später erneut.",
    unavailable:
      "Die Anmeldung ist gerade nicht möglich. Bitte versuche es später erneut.",
  },
  service: {
    hubTitle: "Kundenservice",
    orderProofHint:
      "Gib die Bestellnummer und die E-Mail-Adresse deiner Bestellung ein. Du findest beides in deiner Bestellbestätigung.",
    cancelTitle: "Bestellung stornieren",
    cancelIntro:
      "Hier kannst du die Stornierung deiner Bestellung beantragen. Das ist eine Anfrage: Wir prüfen sie und schicken dir das Ergebnis per E-Mail. Es wird nicht automatisch Geld erstattet.",
    returnTitle: "Bestellung zurücksenden",
    returnIntro:
      "Hier kannst du eine Rücksendung für deine gesamte Bestellung oder für einen Teil davon beantragen. Wir prüfen deine Anfrage und schicken dir per E-Mail den nächsten Schritt.",
    withdrawTitle: "Vertrag widerrufen",
    withdrawIntro:
      "Hier widerrufst du deinen Kaufvertrag innerhalb der Widerrufsfrist, ohne Angabe von Gründen. Gib deinen Namen, die Bestellnummer und die E-Mail-Adresse der Bestellung ein. Nach dem Absenden schicken wir dir sofort eine Eingangsbestätigung mit Datum und Uhrzeit per E-Mail.",
    withdrawConfirm: "Widerruf bestätigen",
    name: "Dein Name",
    loadItems: "Artikel für die Rücksendung auswählen",
    loadingItems: "Artikel werden geladen…",
    pickerHint:
      "Gib zuerst Bestellnummer und E-Mail-Adresse ein. Möchtest du nur einen Teil zurücksenden? Dann wähle hier deine Artikel aus. Wenn nicht, gilt die Rücksendung für die gesamte Bestellung.",
    pickerLegend: "Wie viele Stücke möchtest du zurücksenden?",
    item: "Artikel",
    pickedOf: "höchstens {max}",
    privacyTitle: "Datenschutzanfrage",
    privacyIntro:
      "Beantrage Auskunft über deine Daten oder deren Löschung. Wir prüfen zuerst, ob die Anfrage von dir kommt, und melden uns danach per E-Mail.",
    orderNumber: "Bestellnummer",
    orderNumberHint: "Nur die Nummer, zum Beispiel 1042.",
    email: "E-Mail-Adresse der Bestellung",
    emailHint: "Die E-Mail-Adresse, die du beim Bezahlen verwendet hast.",
    reason: "Grund",
    message: "Anmerkung",
    messageHint: "Schreibe hier keine Passwörter oder Zahlungsdaten.",
    optional: "optional",
    requestKind: "Was möchtest du beantragen?",
    kindAccess: "Auskunft über meine Daten",
    kindDeletion: "Löschung meiner Daten",
    submit: "Anfrage senden",
    submitting: "Wird gesendet…",
    errorSummary: "Bitte prüfe diese Felder:",
    backToStatus: "Zurück zu deiner Bestellung",
    backToShop: "Zurück zum Shop",
    reasons: {
      changed_mind: "Ich habe es mir anders überlegt",
      ordered_by_mistake: "Ich habe versehentlich bestellt",
      delivery_too_slow: "Die Lieferung dauert zu lange",
      damaged: "Beschädigt erhalten",
      defective: "Defekt",
      wrong_item: "Falsches Produkt erhalten",
      not_as_described: "Nicht wie beschrieben",
      late_delivery: "Zu spät geliefert",
      other: "Anderer Grund",
    },
    fieldErrors: {
      required: "Dieses Feld ist erforderlich.",
      invalid_email: "Bitte gib eine gültige E-Mail-Adresse ein.",
      no_items: "Wähle mindestens ein Stück für die Rücksendung aus.",
      invalid_order_number: "Gib nur die Bestellnummer ein, ohne Buchstaben.",
    },
    outcomes: {
      cancelReceived:
        "Anfrage erhalten. Wir prüfen deine Stornierungsanfrage und schicken dir das Ergebnis per E-Mail.",
      returnReceived:
        "Anfrage erhalten. Wir prüfen deine Rücksendung und schicken dir den nächsten Schritt per E-Mail.",
      withdrawReceived:
        "Dein Widerruf ist bei uns eingegangen. Wir haben dir eine Eingangsbestätigung mit Datum und Uhrzeit per E-Mail geschickt.",
      withdrawReceivedPending:
        "Dein Widerruf ist bei uns eingegangen. Die Eingangsbestätigung mit Datum und Uhrzeit folgt per E-Mail; sie kann einen Moment dauern.",
      privacyReceived:
        "Anfrage erhalten. Wir melden uns per E-Mail, sobald wir sie bearbeitet haben.",
      notFound:
        "Wir haben mit diesen Angaben keine Bestellung gefunden. Bitte prüfe Bestellnummer und E-Mail-Adresse.",
      notCancellable:
        "Diese Bestellung kann nicht mehr storniert werden. Ist dein Paket schon unterwegs oder geliefert? Dann beantrage eine Rücksendung.",
      alreadyRequested:
        "Für diese Produkte wurde bereits eine Rücksendung beantragt. Wir melden uns per E-Mail, sobald wir sie geprüft haben.",
      rateLimited:
        "Zu viele Versuche. Bitte warte einige Minuten und versuche es erneut.",
      invalid:
        "Wir konnten deine Anfrage nicht verarbeiten. Bitte prüfe deine Angaben.",
      unavailable:
        "Das ist gerade nicht möglich. Bitte versuche es später erneut; es wurde nichts gesendet.",
    },
  },
  statusLinks: {
    heading: "Hilfe zu dieser Bestellung?",
    cancel: "Stornierung beantragen",
    returnOrder: "Rücksendung beantragen",
    withdraw: "Vertrag widerrufen",
    invoice: "Rechnung herunterladen (Entwurf)",
  },
  states: {
    loading: "Wird geladen …",
    backendUnavailable:
      "Der Shop ist gerade nicht erreichbar. Bitte versuche es später erneut.",
    retry: "Erneut versuchen",
  },
  catalogue: {
    heading: "Alle Produkte",
    intro: "Entdecke unsere Demoprodukte. Bezahlt wird nur im Testmodus.",
    empty: "Zurzeit sind keine Produkte verfügbar.",
    fromPrice: "ab {price}",
    soldOut: "Ausverkauft",
    priceUnavailable: "Preis nicht verfügbar",
  },
  product: {
    addToCart: "In den Warenkorb",
    adding: "Wird hinzugefügt …",
    added: "Zum Warenkorb hinzugefügt.",
    viewCart: "Zum Warenkorb",
    unavailable: "Nicht verfügbar",
    unavailableHint:
      "Diese Variante ist derzeit nicht auf Lager und kann nicht bestellt werden.",
    inStock: "Auf Lager",
    chooseOption: "{option} wählen",
    optionLegend: "{option}",
    quantity: "Menge",
    inclVat: "inkl. MwSt.",
    backToCatalogue: "Zurück zu allen Produkten",
    imageAlt: "Bild von {title}",
    safetyHeading: "Produktsicherheit",
    safetyManufacturer: "Hersteller",
    safetyResponsible: "Verantwortliche Person in der EU",
    safetyWarnings: "Warn- und Sicherheitshinweise",
    safetyIdentifiers: "Artikelnummer",
    addError:
      "Das Produkt konnte nicht hinzugefügt werden. Bitte versuche es erneut.",
    addUnavailable: "Dieses Produkt ist in diesem Shop nicht verfügbar.",
    addPaymentPending:
      "Deine Zahlung wird gerade bestätigt, deshalb kann dein Warenkorb jetzt nicht geändert werden. Dein Warenkorb bleibt erhalten.",
    quantityLimitReached:
      "Du kannst höchstens {max} Stück dieser Variante im Warenkorb haben.",
  },
  cart: {
    title: "Warenkorb",
    empty: "Dein Warenkorb ist leer.",
    emptyCta: "Weiter einkaufen",
    product: "Produkt",
    unitPrice: "Stückpreis",
    quantity: "Menge",
    lineTotal: "Summe",
    quantityFor: "Menge für {title}",
    updateQuantity: "Menge aktualisieren",
    updateQuantityFor: "Menge aktualisieren: {title}",
    remove: "Entfernen",
    removeItem: "{title} entfernen",
    summary: "Übersicht",
    subtotal: "Zwischensumme",
    shipping: "Versand",
    shippingAtCheckout: "An der Kasse",
    freeShippingHint: "Kostenloser Versand ab {amount} €",
    tax: "Enthaltene MwSt.",
    total: "Gesamtsumme",
    inclVatNote: "Preise inklusive MwSt. (Testkonfiguration).",
    checkout: "Zur Kasse",
    continueShopping: "Weiter einkaufen",
    resetNotice:
      "Dein vorheriger Warenkorb ist nicht mehr verfügbar. Wir haben einen neuen, leeren Warenkorb für dich angelegt.",
    updateError:
      "Der Warenkorb konnte nicht aktualisiert werden. Bitte versuche es erneut.",
    paymentPending:
      "Deine Zahlung wird gerade bestätigt, deshalb kann dein Warenkorb jetzt nicht geändert werden. Dein Warenkorb bleibt erhalten; es wird nichts doppelt abgebucht. Bitte warte kurz und lade die Seite neu.",
    reload: "Seite neu laden",
    maxQuantityHint: "Höchstens {max} pro Produkt.",
  },
  checkout: {
    title: "Kasse",
    intro:
      "Gib deine Daten ein. Danach geht es weiter zur sicheren Bezahlseite von Stripe (Testmodus).",
    contactLegend: "Kontaktdaten",
    addressLegend: "Lieferadresse",
    email: "E-Mail-Adresse",
    emailHint: "Zum Beispiel name@beispiel.de",
    firstName: "Vorname",
    lastName: "Nachname",
    address1: "Straße und Hausnummer",
    address2: "Adresszusatz",
    optional: "optional",
    postalCode: "Postleitzahl",
    postalCodeHint: "Fünf Ziffern, zum Beispiel 10115",
    city: "Ort",
    country: "Land",
    countryName: "Deutschland",
    countryFixedHint:
      "Dieser Shop liefert nur innerhalb Deutschlands. Das Land kannst du oben über die Sprachauswahl wechseln.",
    billingNote: "Die Rechnungsadresse entspricht der Lieferadresse.",
    submit: "Weiter zur Zahlung",
    submitting: "Einen Moment …",
    summary: "Deine Bestellung",
    shippingMethod: "Versand",
    testPaymentNote:
      "Testmodus: Es wird kein echtes Geld abgebucht. Verwende eine Testkarte von Stripe.",
    emptyCart: "Dein Warenkorb ist leer. Lege zuerst ein Produkt hinein.",
    errorSummary: "Bitte prüfe die markierten Felder.",
    errors: {
      required: "Dieses Feld ist erforderlich.",
      invalid_email: "Bitte gib eine gültige E-Mail-Adresse ein.",
      invalid_postal_code:
        "Bitte gib eine gültige deutsche Postleitzahl ein, zum Beispiel 10115.",
      invalid_cart:
        "Dein Warenkorb ist nicht mehr gültig. Gehe zurück zum Warenkorb und versuche es erneut.",
      cart_completed: "Dieser Warenkorb wurde bereits bezahlt.",
      missing_field: "Es fehlen Angaben. Bitte fülle alle Pflichtfelder aus.",
      invalid_address: "Die Adresse ist unvollständig oder ungültig.",
      unsupported_country: "In dieses Land können wir nicht liefern.",
      item_unavailable:
        "Mindestens ein Produkt ist nicht mehr verfügbar. Bitte passe deinen Warenkorb an.",
      no_shipping_method:
        "Es ist keine Versandart verfügbar. Bitte versuche es später erneut.",
      rate_limited:
        "Zu viele Versuche. Bitte warte eine Minute und versuche es erneut.",
      store_not_active:
        "Dieser Shop nimmt im Moment keine Bestellungen an. Bitte versuche es später erneut.",
      store_misconfigured:
        "Dieser Shop kann im Moment keine Zahlungen annehmen. Bitte versuche es später erneut.",
      product_not_available:
        "Ein oder mehrere Produkte sind in diesem Shop nicht verfügbar. Bitte passe deinen Warenkorb an.",
      payment_pending:
        "Deine Zahlung wird noch verarbeitet. Bitte warte einen Moment und prüfe deine Bestellung; es wird nichts doppelt abgebucht.",
      price_changed:
        "Die Summe deiner Bestellung hat sich geändert. Bitte prüfe die neue Summe und gehe dann erneut weiter zur Zahlung.",
      below_store_price:
        "Gutscheincodes können in diesem Shop im Moment nicht verwendet werden. Entferne den Code aus deinem Warenkorb und versuche es erneut.",
      generic: "Etwas ist schiefgelaufen. Bitte versuche es erneut.",
      backend_unavailable:
        "Der Shop ist gerade nicht erreichbar. Bitte versuche es später erneut.",
    },
  },
  payment: {
    pendingTitle: "Zahlung wird bestätigt",
    pendingText:
      "Wir warten auf die Bestätigung deiner Zahlung. Diese Seite aktualisiert sich automatisch.",
    pendingStalled:
      "Die Bestätigung dauert länger als erwartet. Prüfe es später erneut; es wird nichts doppelt abgebucht.",
    checkAgain: "Erneut prüfen",
    checking: "Wird geprüft …",
    paidTitle: "Vielen Dank für deine Bestellung",
    paidText:
      "Deine Zahlung ist bestätigt. Dies ist eine Testbestellung; es wird nichts versendet.",
    orderNumber: "Bestellnummer",
    orderDate: "Bestelldatum",
    shipTo: "Lieferung an",
    email: "E-Mail-Adresse",
    bookmarkHint:
      "Speichere diese Seite als Lesezeichen, um deine Bestellung später in diesem Browser wiederzufinden.",
    failedTitle: "Zahlung fehlgeschlagen",
    failedText:
      "Deine Zahlung ist nicht gelungen. Es wurde nichts abgebucht. Du kannst es über deinen Warenkorb erneut versuchen.",
    expiredTitle: "Zahlungssitzung abgelaufen",
    expiredText:
      "Die Zahlungssitzung ist abgelaufen. Es wurde nichts abgebucht. Starte den Bezahlvorgang erneut über deinen Warenkorb.",
    canceledTitle: "Zahlung storniert",
    canceledText: "Die Zahlung wurde storniert. Es wurde nichts abgebucht.",
    needsAttentionTitle: "Zahlung erhalten",
    needsAttentionText:
      "Wir haben deine Zahlung erhalten, konnten deine Bestellung aber noch nicht abschließen. Wir melden uns bei dir. Du musst nicht erneut bezahlen.",
    unavailableTitle: "Status vorübergehend nicht verfügbar",
    unavailableText:
      "Wir können den Status deiner Bestellung gerade nicht abrufen. Deine Bestellung und Zahlung gehen nicht verloren; bitte versuche es gleich erneut.",
    noAccessTitle: "Bestellung nicht gefunden",
    noAccessText:
      "Öffne diese Seite in dem Browser, mit dem du bestellt hast. Zum Schutz deiner Daten zeigen wir hier nichts an.",
    backToCart: "Zum Warenkorb",
    backToShop: "Zurück zum Shop",
    items: "Artikel",
  },
  orderStatus: {
    shipmentsTitle: "Versand",
    notShippedYet:
      "Deine Bestellung ist bezahlt und wird vorbereitet. Sobald ein Paket unterwegs ist, siehst du es hier mit Sendungsverfolgung.",
    parcel: "Paket",
    carrier: "Versanddienstleister",
    trackingNumber: "Sendungsnummer",
    trackParcel: "Sendung verfolgen",
    opensInNewTab: "öffnet in einem neuen Tab",
    expectedDelivery: "Voraussichtliche Zustellung",
    deliveredOn: "Zugestellt am",
    shipmentStatus: {
      pending: "Wird vorbereitet",
      in_transit: "Unterwegs",
      out_for_delivery: "Wird heute zugestellt",
      delivered: "Zugestellt",
      exception: "Problem bei der Zustellung",
      lost: "Paket verloren",
      returned_to_sender: "Zurück an den Absender",
    },
    returnsTitle: "Deine Rücksendung",
    returnNumber: "Rücksendung {n}",
    returnRequestedOn: "Beantragt am",
    returnReceivedOn: "Eingegangen am",
    returnClosedOn: "Abgeschlossen am",
    returnProgress: "Fortschritt deiner Rücksendung",
    returnCurrentStep: "aktueller Schritt",
    returnRefund: {
      processing: "Deine Erstattung wird bearbeitet",
      refunded: "Deine Erstattung wurde ausgeführt",
    },
    returnSteps: {
      in_review: "Wird geprüft",
      approved:
        "Genehmigt: Sende das Paket wie in den Versandinformationen beschrieben zurück",
      on_the_way: "Unterwegs zu uns",
      received: "Eingegangen: Wir bearbeiten deine Rücksendung",
      completed: "Abgeschlossen",
      rejected: "Nicht akzeptiert: Melde dich bei uns",
      cancelled: "Storniert",
    },
    requestsTitle: "Etwas ändern?",
    cancelCta: "Stornierung beantragen",
    returnCta: "Rücksendung beantragen",
    cancellationRequested:
      "Dein Stornierungswunsch ist eingegangen. Wir prüfen ihn und melden uns per E-Mail.",
    backToOrder: "Zurück zu deiner Bestellung",
    cancelTitle: "Stornierung beantragen",
    cancelIntro:
      "Wir können stornieren, solange deine Bestellung noch nicht versandt ist. Ein Mitarbeiter prüft deinen Wunsch; eine Erstattung folgt erst nach dieser Prüfung.",
    returnTitle: "Rücksendung beantragen",
    returnIntro:
      "Beantrage eine Rücksendung für die Artikel, die du erhalten hast. Ein Mitarbeiter prüft deinen Antrag und sagt dir, wie du zurücksenden kannst.",
    emailLabel: "E-Mail-Adresse deiner Bestellung",
    emailHint: "Zur Kontrolle: die Adresse, mit der du bestellt hast.",
    reasonLabel: "Grund",
    submit: "Antrag senden",
    cancelReasons: {
      changed_mind: "Ich habe es mir anders überlegt",
      ordered_by_mistake: "Versehentlich bestellt",
      delivery_too_slow: "Die Lieferung dauert zu lange",
      other: "Anderer Grund",
    },
    returnReasons: {
      changed_mind: "Ich möchte es doch nicht",
      damaged: "Beschädigt erhalten",
      defective: "Funktioniert nicht richtig",
      wrong_item: "Falschen Artikel erhalten",
      not_as_described: "Anders als beschrieben",
      late_delivery: "Zu spät geliefert",
      other: "Anderer Grund",
    },
    results: {
      cancellation_requested:
        "Stornierungswunsch eingegangen. Wir melden uns per E-Mail.",
      received: "Antrag eingegangen. Wir melden uns per E-Mail.",
      under_review:
        "Rücksendeantrag eingegangen. Wir prüfen ihn und melden uns per E-Mail.",
      not_found:
        "Wir konnten deine Bestellung mit dieser E-Mail-Adresse nicht finden. Prüfe die Adresse und versuche es erneut.",
      not_cancellable:
        "Diese Bestellung kann nicht mehr storniert werden. Hast du das Paket erhalten? Dann beantrage eine Rücksendung.",
      return_already_requested:
        "Für diese Artikel wurde bereits eine Rücksendung beantragt.",
      return_not_possible:
        "Eine Rücksendung ist für diese Bestellung derzeit nicht möglich. Melde dich bei uns, wenn du Fragen hast.",
      rate_limited:
        "Zu viele Versuche. Bitte warte kurz und versuche es später erneut.",
      unavailable:
        "Das klappt gerade nicht. Versuche es in ein paar Minuten erneut.",
      invalid: "Bitte prüfe deine Eingaben und versuche es erneut.",
    },
  },
  newsletter: {
    title: "Anmeldung bestätigen",
    intro:
      "Bestätige, dass du Newsletter-E-Mails dieses Shops erhalten möchtest. Erst nach deiner Bestätigung senden wir dir E-Mails.",
    confirm: "Anmeldung bestätigen",
    successTitle: "Anmeldung bestätigt",
    successText:
      "Danke. Du erhältst ab jetzt den Newsletter. Du kannst dich jederzeit wieder abmelden.",
    invalidTitle: "Link ungültig oder abgelaufen",
    invalidText:
      "Dieser Bestätigungslink ist nicht gültig oder abgelaufen. Melde dich erneut an, um einen neuen Link zu erhalten.",
    rateLimitedTitle: "Zu viele Versuche",
    rateLimitedText:
      "Es gab zu viele Versuche. Bitte versuche es in ein paar Minuten erneut.",
    unavailableTitle: "Vorübergehend nicht verfügbar",
    unavailableText:
      "Wir können deine Anmeldung gerade nicht bestätigen. Öffne den Link in der E-Mail in ein paar Minuten erneut.",
    backToShop: "Zum Shop",
  },
  countries: {
    nl: "Niederlande",
    de: "Deutschland",
  },
  cancelled: {
    title: "Zahlung abgebrochen",
    text: "Du hast die Zahlung abgebrochen. Es wurde nichts abgebucht und dein Warenkorb bleibt erhalten.",
    backToCart: "Zurück zum Warenkorb",
  },
  notFound: {
    title: "Seite nicht gefunden",
    text: "Diese Seite oder dieses Produkt gibt es nicht (mehr).",
    backHome: "Zum Shop",
  },
  error: {
    title: "Etwas ist schiefgelaufen",
    text: "Ein unerwarteter Fehler ist aufgetreten. Bitte versuche es erneut.",
    retry: "Erneut versuchen",
    backHome: "Zum Shop",
  },
}
