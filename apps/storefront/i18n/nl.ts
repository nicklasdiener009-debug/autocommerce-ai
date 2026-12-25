// Dutch (nl-NL) storefront strings.
// review: needed (hand-written for PROMPT-002; no native-speaker review recorded yet)
import type { Dictionary } from "./types"

export const nl: Dictionary = {
  meta: {
    siteName: "AutoCommerce Demo",
    homeTitle: "AutoCommerce Demo – Nederland",
    homeDescription:
      "Demowinkel van AutoCommerce. Geen echte bestellingen, alleen testbetalingen.",
    cartTitle: "Winkelwagen",
    checkoutTitle: "Afrekenen",
    orderTitle: "Je bestelling",
    cancelTitle: "Bestelling annuleren",
    returnTitle: "Bestelling retourneren",
    privacyTitle: "Privacyverzoek",
    withdrawTitle: "Overeenkomst herroepen",
  },
  chooser: {
    title: "Kies je winkel",
    intro: "Prijzen in euro, bezorging alleen binnen het gekozen land.",
    enter: "Naar de winkel voor Nederland",
    market: "Nederland · Nederlands",
    suggested: "Voorgesteld op basis van je browsertaal",
  },
  banner: {
    text: "Demowinkel: er worden geen echte bestellingen verwerkt en alleen testbetalingen geaccepteerd.",
  },
  legal: {
    imprint: "Bedrijfsgegevens",
    privacy: "Privacyverklaring",
    terms: "Algemene voorwaarden",
    withdrawal: "Herroepingsrecht",
    orderWithObligation: "Bestelling met betalingsverplichting",
    shipping: "Verzending en retour",
    cookies: "Cookies",
    draftNote:
      "[PLACEHOLDER] Concept: deze tekst is nog niet door een jurist gecontroleerd en is niet geldig voor echte verkopen.",
    sellerIncompleteNote:
      "Let op: de verkopergegevens zijn nog niet ingevuld; waarden als […] zijn plaatshouders.",
    withdrawalFormLink: "Modelformulier voor herroeping",
    checkoutIntro: "Lees dit voordat je bestelt:",
    checkoutPricesNote:
      "Alle prijzen zijn inclusief btw. De verzendkosten zie je in het overzicht voordat je bestelt.",
    checkoutWithdrawalNote:
      "Informatie over je herroepingsrecht vind je bij het herroepingsrecht, samen met het modelformulier.",
    checkoutLinksIntro: "Juridische informatie",
    pageBack: "Terug naar de winkel",
  },
  nav: {
    skipToContent: "Naar de inhoud",
    primary: "Hoofdmenu",
    home: "Winkel",
    cart: "Winkelwagen",
    language: "Taal en land",
    languageCurrent: "Nederlands (Nederland)",
    switchTo: "Wissel naar {language}",
    ownLanguageName: "Nederlands",
  },
  footer: {
    demoNote:
      "Dit is een demowinkel. Producten zijn fictief en er wordt niets verzonden.",
    pricesNote: "Alle prijzen in euro, inclusief btw (testconfiguratie).",
    serviceNav: "Klantenservice",
    cancelLink: "Bestelling annuleren",
    returnLink: "Bestelling retourneren",
    privacyLink: "Privacyverzoek",
    withdrawLink: "Overeenkomst herroepen",
  },
  newsletterSignup: {
    heading: "Nieuwsbrief",
    label: "E-mailadres",
    hint: "We sturen je eerst een e-mail om je aanmelding te bevestigen.",
    submit: "Aanmelden",
    submitting: "Bezig met aanmelden…",
    received:
      "Aanvraag ontvangen. We sturen je een e-mail om je aanmelding te bevestigen.",
    invalid: "Vul een geldig e-mailadres in.",
    rateLimited: "Te veel pogingen. Wacht even en probeer het later opnieuw.",
    unavailable: "Aanmelden is nu niet mogelijk. Probeer het later opnieuw.",
  },
  service: {
    hubTitle: "Klantenservice",
    orderProofHint:
      "Vul het bestelnummer en het e-mailadres van je bestelling in. Je vindt ze in je bestelbevestiging.",
    cancelTitle: "Bestelling annuleren",
    cancelIntro:
      "Je kunt hier vragen om je bestelling te annuleren. Dit is een verzoek: we beoordelen het en e-mailen je het resultaat. Er wordt niet automatisch geld teruggestort.",
    returnTitle: "Bestelling retourneren",
    returnIntro:
      "Je kunt hier een retour aanvragen voor je hele bestelling of voor een deel ervan. We beoordelen je verzoek en e-mailen je wat de volgende stap is.",
    withdrawTitle: "Overeenkomst herroepen",
    withdrawIntro:
      "Hier herroep je je koopovereenkomst binnen de bedenktijd, zonder opgave van redenen. Vul je naam, het bestelnummer en het e-mailadres van de bestelling in. Na het versturen sturen we je direct een ontvangstbevestiging met datum en tijd per e-mail.",
    withdrawConfirm: "Herroeping bevestigen",
    name: "Je naam",
    loadItems: "Kies welke producten je retourneert",
    loadingItems: "Producten ophalen…",
    pickerHint:
      "Vul eerst het bestelnummer en e-mailadres in. Wil je maar een deel retourneren? Kies dan hier je producten. Doe je dat niet, dan geldt de retour voor de hele bestelling.",
    pickerLegend: "Hoeveel stuks wil je retourneren?",
    item: "Product",
    pickedOf: "maximaal {max}",
    privacyTitle: "Privacyverzoek",
    privacyIntro:
      "Vraag inzage in je gegevens of verwijdering ervan. We controleren eerst of het verzoek van jou komt en e-mailen je daarna.",
    orderNumber: "Bestelnummer",
    orderNumberHint: "Alleen het nummer, bijvoorbeeld 1042.",
    email: "E-mailadres van de bestelling",
    emailHint: "Het e-mailadres dat je bij het afrekenen hebt gebruikt.",
    reason: "Reden",
    message: "Toelichting",
    messageHint: "Schrijf hier geen wachtwoorden of betaalgegevens.",
    optional: "optioneel",
    requestKind: "Wat wil je aanvragen?",
    kindAccess: "Inzage in mijn gegevens",
    kindDeletion: "Verwijdering van mijn gegevens",
    submit: "Verzoek versturen",
    submitting: "Bezig met versturen…",
    errorSummary: "Controleer de volgende velden:",
    backToStatus: "Terug naar je bestelling",
    backToShop: "Terug naar de winkel",
    reasons: {
      changed_mind: "Ik heb me bedacht",
      ordered_by_mistake: "Ik heb per ongeluk besteld",
      delivery_too_slow: "De levering duurt te lang",
      damaged: "Beschadigd ontvangen",
      defective: "Defect",
      wrong_item: "Verkeerd product ontvangen",
      not_as_described: "Niet zoals beschreven",
      late_delivery: "Te laat geleverd",
      other: "Andere reden",
    },
    fieldErrors: {
      required: "Dit veld is verplicht.",
      invalid_email: "Vul een geldig e-mailadres in.",
      invalid_order_number: "Vul alleen het bestelnummer in, zonder letters.",
      no_items: "Kies minstens één stuk om te retourneren.",
    },
    outcomes: {
      cancelReceived:
        "Verzoek ontvangen. We beoordelen je annuleringsverzoek en e-mailen je het resultaat.",
      returnReceived:
        "Verzoek ontvangen. We beoordelen je retour en e-mailen je de volgende stap.",
      withdrawReceived:
        "We hebben je herroeping ontvangen. We hebben je een ontvangstbevestiging met datum en tijd per e-mail gestuurd.",
      withdrawReceivedPending:
        "We hebben je herroeping ontvangen. De ontvangstbevestiging met datum en tijd volgt per e-mail; dat kan even duren.",
      privacyReceived:
        "Verzoek ontvangen. We e-mailen je zodra we het hebben behandeld.",
      notFound:
        "We hebben geen bestelling gevonden met deze gegevens. Controleer het bestelnummer en het e-mailadres.",
      notCancellable:
        "Deze bestelling kan niet meer worden geannuleerd. Is je pakket al onderweg of bezorgd? Vraag dan een retour aan.",
      alreadyRequested:
        "Voor deze producten is al een retour aangevraagd. We e-mailen je zodra we het hebben beoordeeld.",
      rateLimited:
        "Te veel pogingen. Wacht een paar minuten en probeer het opnieuw.",
      invalid: "We konden je verzoek niet verwerken. Controleer de gegevens.",
      unavailable:
        "Dit is nu niet mogelijk. Probeer het later opnieuw; er is niets verstuurd.",
    },
  },
  statusLinks: {
    heading: "Hulp nodig bij deze bestelling?",
    cancel: "Annulering aanvragen",
    returnOrder: "Retour aanvragen",
    withdraw: "Overeenkomst herroepen",
    invoice: "Factuur downloaden (concept)",
  },
  states: {
    loading: "Bezig met laden…",
    backendUnavailable:
      "De winkel is op dit moment niet bereikbaar. Probeer het later opnieuw.",
    retry: "Opnieuw proberen",
  },
  catalogue: {
    heading: "Alle producten",
    intro: "Ontdek onze demoproducten. Betalen gaat alleen in testmodus.",
    empty: "Er zijn op dit moment geen producten beschikbaar.",
    fromPrice: "vanaf {price}",
    soldOut: "Uitverkocht",
    priceUnavailable: "Prijs niet beschikbaar",
  },
  product: {
    addToCart: "In winkelwagen",
    adding: "Wordt toegevoegd…",
    added: "Toegevoegd aan je winkelwagen.",
    viewCart: "Bekijk winkelwagen",
    unavailable: "Niet beschikbaar",
    unavailableHint:
      "Deze variant is op dit moment niet op voorraad en kan niet worden besteld.",
    inStock: "Op voorraad",
    chooseOption: "Kies {option}",
    optionLegend: "{option}",
    quantity: "Aantal",
    inclVat: "incl. btw",
    backToCatalogue: "Terug naar alle producten",
    imageAlt: "Afbeelding van {title}",
    safetyHeading: "Productveiligheid",
    safetyManufacturer: "Fabrikant",
    safetyResponsible: "Verantwoordelijke persoon in de EU",
    safetyWarnings: "Waarschuwingen en veiligheidsinformatie",
    safetyIdentifiers: "Artikelnummer",
    addError: "Het product kon niet worden toegevoegd. Probeer het opnieuw.",
    addUnavailable: "Dit product is niet beschikbaar in deze winkel.",
    addPaymentPending:
      "Je betaling wordt nog bevestigd, daarom kan je winkelwagen nu niet worden gewijzigd. Je winkelwagen blijft bewaard.",
    quantityLimitReached:
      "Je kunt maximaal {max} stuks van deze variant in je winkelwagen hebben.",
  },
  cart: {
    title: "Winkelwagen",
    empty: "Je winkelwagen is leeg.",
    emptyCta: "Verder winkelen",
    product: "Product",
    unitPrice: "Prijs per stuk",
    quantity: "Aantal",
    lineTotal: "Totaal",
    quantityFor: "Aantal voor {title}",
    updateQuantity: "Aantal bijwerken",
    updateQuantityFor: "Aantal bijwerken: {title}",
    remove: "Verwijderen",
    removeItem: "{title} verwijderen",
    summary: "Overzicht",
    subtotal: "Subtotaal",
    shipping: "Verzendkosten",
    shippingAtCheckout: "Bij het afrekenen",
    freeShippingHint: "Gratis verzending vanaf € {amount}",
    tax: "Waarvan btw",
    total: "Totaal",
    inclVatNote: "Prijzen inclusief btw (testconfiguratie).",
    checkout: "Afrekenen",
    continueShopping: "Verder winkelen",
    resetNotice:
      "Je vorige winkelwagen is niet meer beschikbaar. We zijn een nieuwe, lege winkelwagen voor je gestart.",
    updateError:
      "De winkelwagen kon niet worden bijgewerkt. Probeer het opnieuw.",
    paymentPending:
      "Je betaling wordt nog bevestigd, daarom kan je winkelwagen nu niet worden gewijzigd. Je winkelwagen blijft bewaard; er wordt niets dubbel afgeschreven. Wacht even en laad de pagina opnieuw.",
    reload: "Pagina opnieuw laden",
    maxQuantityHint: "Maximaal {max} per product.",
  },
  checkout: {
    title: "Afrekenen",
    intro:
      "Vul je gegevens in. Daarna ga je naar de beveiligde betaalpagina van Stripe (testmodus).",
    contactLegend: "Contactgegevens",
    addressLegend: "Bezorgadres",
    email: "E-mailadres",
    emailHint: "Bijvoorbeeld naam@voorbeeld.nl",
    firstName: "Voornaam",
    lastName: "Achternaam",
    address1: "Straat en huisnummer",
    address2: "Adresregel 2",
    optional: "optioneel",
    postalCode: "Postcode",
    postalCodeHint: "Vier cijfers en twee letters, bijvoorbeeld 1234 AB",
    city: "Plaats",
    country: "Land",
    countryName: "Nederland",
    countryFixedHint:
      "In deze winkel bezorgen we alleen in Nederland. Wissel van land via de taalkeuze bovenaan.",
    billingNote: "Het factuuradres is gelijk aan het bezorgadres.",
    submit: "Doorgaan naar betalen",
    submitting: "Even geduld…",
    summary: "Je bestelling",
    shippingMethod: "Verzending",
    testPaymentNote:
      "Testmodus: er wordt geen echt geld afgeschreven. Gebruik een testkaart van Stripe.",
    emptyCart: "Je winkelwagen is leeg. Voeg eerst een product toe.",
    errorSummary: "Controleer de gemarkeerde velden.",
    errors: {
      required: "Dit veld is verplicht.",
      invalid_email: "Vul een geldig e-mailadres in.",
      invalid_postal_code:
        "Vul een geldige Nederlandse postcode in, bijvoorbeeld 1234 AB.",
      invalid_cart:
        "Je winkelwagen is niet meer geldig. Ga terug naar de winkelwagen en probeer het opnieuw.",
      cart_completed: "Deze winkelwagen is al afgerekend.",
      missing_field: "Er ontbreken gegevens. Vul alle verplichte velden in.",
      invalid_address: "Het adres is onvolledig of ongeldig.",
      unsupported_country: "In dit land kunnen we niet bezorgen.",
      item_unavailable:
        "Een of meer producten zijn niet meer beschikbaar. Pas je winkelwagen aan.",
      no_shipping_method:
        "Er is geen verzendmethode beschikbaar. Probeer het later opnieuw.",
      rate_limited:
        "Te veel pogingen. Wacht een minuut en probeer het opnieuw.",
      store_not_active:
        "Deze winkel is op dit moment niet open voor bestellingen. Probeer het later opnieuw.",
      store_misconfigured:
        "Deze winkel kan op dit moment geen betalingen aannemen. Probeer het later opnieuw.",
      product_not_available:
        "Een of meer producten zijn niet beschikbaar in deze winkel. Pas je winkelwagen aan.",
      payment_pending:
        "Je betaling wordt nog verwerkt. Wacht even en bekijk je bestelling; er wordt niets dubbel afgeschreven.",
      price_changed:
        "Het totaal van je bestelling is gewijzigd. Controleer het nieuwe totaal en ga daarna opnieuw door naar betalen.",
      below_store_price:
        "Kortingscodes kunnen op dit moment niet in deze winkel worden gebruikt. Verwijder de code uit je winkelwagen en probeer het opnieuw.",
      generic: "Er is iets misgegaan. Probeer het opnieuw.",
      backend_unavailable:
        "De winkel is op dit moment niet bereikbaar. Probeer het later opnieuw.",
    },
  },
  payment: {
    pendingTitle: "Betaling wordt bevestigd",
    pendingText:
      "We wachten op de bevestiging van je betaling. Deze pagina wordt automatisch bijgewerkt.",
    pendingStalled:
      "De bevestiging duurt langer dan verwacht. Controleer het later opnieuw; er wordt niets dubbel afgeschreven.",
    checkAgain: "Opnieuw controleren",
    checking: "Bezig met controleren…",
    paidTitle: "Bedankt voor je bestelling",
    paidText:
      "Je betaling is bevestigd. Dit is een testbestelling; er wordt niets verzonden.",
    orderNumber: "Bestelnummer",
    orderDate: "Besteldatum",
    shipTo: "Bezorgen aan",
    email: "E-mailadres",
    bookmarkHint:
      "Bewaar deze pagina als bladwijzer om je bestelling later terug te zien in deze browser.",
    failedTitle: "Betaling mislukt",
    failedText:
      "Je betaling is niet gelukt. Er is niets afgeschreven. Je kunt het opnieuw proberen vanuit je winkelwagen.",
    expiredTitle: "Betaalsessie verlopen",
    expiredText:
      "De betaalsessie is verlopen. Er is niets afgeschreven. Start het afrekenen opnieuw vanuit je winkelwagen.",
    canceledTitle: "Betaling geannuleerd",
    canceledText: "De betaling is geannuleerd. Er is niets afgeschreven.",
    needsAttentionTitle: "Betaling ontvangen",
    needsAttentionText:
      "We hebben je betaling ontvangen, maar konden je bestelling nog niet afronden. We nemen contact met je op. Je hoeft niet opnieuw te betalen.",
    unavailableTitle: "Status tijdelijk niet beschikbaar",
    unavailableText:
      "We kunnen de status van je bestelling nu niet ophalen. Je bestelling en betaling zijn niet verloren; probeer het zo opnieuw.",
    noAccessTitle: "Bestelling niet gevonden",
    noAccessText:
      "Open deze pagina in de browser waarmee je hebt besteld. Om je gegevens te beschermen tonen we hier niets.",
    backToCart: "Naar de winkelwagen",
    backToShop: "Terug naar de winkel",
    items: "Artikelen",
  },
  orderStatus: {
    shipmentsTitle: "Verzending",
    notShippedYet:
      "Je bestelling is betaald en wordt voorbereid. Zodra er een pakket onderweg is, zie je het hier met een volglink.",
    parcel: "Pakket",
    carrier: "Vervoerder",
    trackingNumber: "Trackingnummer",
    trackParcel: "Volg je pakket",
    opensInNewTab: "opent in een nieuw tabblad",
    expectedDelivery: "Verwachte bezorging",
    deliveredOn: "Bezorgd op",
    shipmentStatus: {
      pending: "Wordt voorbereid",
      in_transit: "Onderweg",
      out_for_delivery: "Wordt vandaag bezorgd",
      delivered: "Bezorgd",
      exception: "Probleem met de levering",
      lost: "Pakket kwijt",
      returned_to_sender: "Terug naar afzender",
    },
    returnsTitle: "Je retour",
    returnNumber: "Retour {n}",
    returnRequestedOn: "Aangevraagd op",
    returnReceivedOn: "Ontvangen op",
    returnClosedOn: "Afgerond op",
    returnProgress: "Voortgang van je retour",
    returnCurrentStep: "huidige stap",
    returnRefund: {
      processing: "Je terugbetaling wordt verwerkt",
      refunded: "Je terugbetaling is uitgevoerd",
    },
    returnSteps: {
      in_review: "Wordt beoordeeld",
      approved:
        "Goedgekeurd: stuur het pakket terug zoals beschreven bij Verzending en retour",
      on_the_way: "Onderweg naar ons",
      received: "Ontvangen: we verwerken je retour",
      completed: "Afgerond",
      rejected: "Niet geaccepteerd: neem contact met ons op",
      cancelled: "Geannuleerd",
    },
    requestsTitle: "Iets aanpassen?",
    cancelCta: "Annulering aanvragen",
    returnCta: "Retour aanvragen",
    cancellationRequested:
      "Je annuleringsverzoek is ontvangen. We bekijken het en laten het je weten per e-mail.",
    backToOrder: "Terug naar je bestelling",
    cancelTitle: "Annulering aanvragen",
    cancelIntro:
      "We kunnen annuleren zolang je bestelling nog niet is verzonden. Een medewerker beoordeelt je verzoek; een terugbetaling volgt alleen na die beoordeling.",
    returnTitle: "Retour aanvragen",
    returnIntro:
      "Vraag een retour aan voor de artikelen die je hebt ontvangen. Een medewerker beoordeelt je verzoek en laat je weten hoe je kunt terugsturen.",
    emailLabel: "E-mailadres van je bestelling",
    emailHint: "Ter controle: het adres waarmee je hebt besteld.",
    reasonLabel: "Reden",
    submit: "Verzoek versturen",
    cancelReasons: {
      changed_mind: "Ik bedoel iets anders",
      ordered_by_mistake: "Per ongeluk besteld",
      delivery_too_slow: "Levering duurt te lang",
      other: "Andere reden",
    },
    returnReasons: {
      changed_mind: "Ik wil het toch niet",
      damaged: "Beschadigd ontvangen",
      defective: "Werkt niet goed",
      wrong_item: "Verkeerd artikel ontvangen",
      not_as_described: "Anders dan beschreven",
      late_delivery: "Te laat geleverd",
      other: "Andere reden",
    },
    results: {
      cancellation_requested:
        "Annuleringsverzoek ontvangen. We laten het je per e-mail weten.",
      received: "Verzoek ontvangen. We laten het je per e-mail weten.",
      under_review:
        "Retourverzoek ontvangen. We bekijken het en laten het je per e-mail weten.",
      not_found:
        "We konden je bestelling niet vinden met dit e-mailadres. Controleer het adres en probeer het opnieuw.",
      not_cancellable:
        "Deze bestelling kan niet meer worden geannuleerd. Is je pakket ontvangen? Vraag dan een retour aan.",
      return_already_requested:
        "Voor deze artikelen is al een retour aangevraagd.",
      return_not_possible:
        "Een retour is voor deze bestelling nu niet mogelijk. Neem contact met ons op als je vragen hebt.",
      rate_limited:
        "Je hebt te vaak geprobeerd. Wacht even en probeer het later opnieuw.",
      unavailable:
        "Dit lukt nu even niet. Probeer het over een paar minuten opnieuw.",
      invalid: "Controleer je invoer en probeer het opnieuw.",
    },
  },
  newsletter: {
    title: "Aanmelding bevestigen",
    intro:
      "Bevestig dat je nieuwsbrief-e-mails van deze winkel wilt ontvangen. Pas na je bevestiging sturen we je e-mails.",
    confirm: "Aanmelding bevestigen",
    successTitle: "Aanmelding bevestigd",
    successText:
      "Bedankt. Je ontvangt vanaf nu de nieuwsbrief. Je kunt je op elk moment weer afmelden.",
    invalidTitle: "Link ongeldig of verlopen",
    invalidText:
      "Deze bevestigingslink is niet geldig of is verlopen. Meld je opnieuw aan om een nieuwe link te krijgen.",
    rateLimitedTitle: "Te veel pogingen",
    rateLimitedText:
      "Er zijn te veel pogingen gedaan. Probeer het over een paar minuten opnieuw.",
    unavailableTitle: "Tijdelijk niet beschikbaar",
    unavailableText:
      "We kunnen je aanmelding nu niet bevestigen. Open de link in de e-mail over een paar minuten opnieuw.",
    backToShop: "Naar de winkel",
  },
  countries: {
    nl: "Nederland",
    de: "Duitsland",
  },
  cancelled: {
    title: "Betaling afgebroken",
    text: "Je hebt het betalen afgebroken. Er is niets afgeschreven en je winkelwagen is bewaard.",
    backToCart: "Terug naar de winkelwagen",
  },
  notFound: {
    title: "Pagina niet gevonden",
    text: "Deze pagina of dit product bestaat niet (meer).",
    backHome: "Naar de winkel",
  },
  error: {
    title: "Er is iets misgegaan",
    text: "Er is een onverwachte fout opgetreden. Probeer het opnieuw.",
    retry: "Opnieuw proberen",
    backHome: "Naar de winkel",
  },
}
