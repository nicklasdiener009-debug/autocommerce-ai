# Support reply macros (nl, de, en)

Status: draft
Owner: Support engineer (B166-01)

Building blocks for a person answering the support inbox. Nothing here is sent by the system: a person reads the case, picks a macro, fills the `{{...}}` fields and approves the reply (human-in-the-loop, [support hand-off](../operations/support-handoff.md)). The automatic drafts in `apps/backend/src/lib/support/draft.ts` stay the source for the first acknowledgement; these macros cover the follow-up answers.

Rules for every macro:

- Only statements from the rule files named under each macro. No delivery dates, no refund or discount promises, no "we have done X" claims. Tracking numbers only from the stored shipment.
- Never copy customer text into a reply. Do not add names, addresses or order numbers beyond the greeting. Use `{{order_number}}` only after the sender is verified through the secure order link.
- Informal register: nl "je", de "du", en neutral.
- Escalated cases (safety, legal, chargeback, fraud, privacy, identity) are answered by a person, not by a macro, except `privacy-request` and `verify-identity`, which only acknowledge.
- Fields: `{{seller_email}}` = `LEGAL_SELLER_EMAIL`, `{{return_address}}` = `LEGAL_RETURN_ADDRESS`, `{{delivery_days}}` = `LEGAL_DELIVERY_DAYS`, `{{site}}` = the store's address with the locale (`/nl` or `/de`).

`apps/backend/src/lib/support/__tests__/faq-macros.unit.spec.ts` checks that every macro exists in all three languages, has no prohibited promise, contains no personal data and keeps the register.

## shipping-cost
Source: `apps/backend/src/lib/markets/shipping.ts` (SHIPPING_RATES: NL EUR 4.95, DE EUR 5.95, free from EUR 50 after discounts); `apps/storefront/lib/legal-content/content-{nl,de}.ts` "shipping".

### nl
Hallo,

Wij bezorgen alleen in Nederland. De verzendkosten zijn EUR 4,95 inclusief btw. Vanaf een bestelwaarde van EUR 50 (na kortingen) is verzending gratis.

Met vriendelijke groet,
Klantenservice

### de
Hallo,

Wir liefern nur nach Deutschland. Die Versandkosten betragen EUR 5,95 inklusive MwSt. Ab einem Bestellwert von EUR 50 (nach Rabatten) ist der Versand kostenlos.

Viele Grüße
Kundenservice

### en
Hello,

We deliver within the Netherlands (shipping EUR 4.95) and within Germany (shipping EUR 5.95); both prices include VAT. Shipping is free from an order value of EUR 50 after discounts.

Kind regards,
Customer service

## delivery-time
Source: `apps/storefront/lib/legal-content/seller.ts` (`LEGAL_DELIVERY_DAYS`), "shipping" legal page; `shipping.ts` states there is no delivery promise.

### nl
Hallo,

De levertijd is {{delivery_days}} werkdagen na ontvangst van de betaling. Een vaste bezorgdatum kunnen we niet geven.

Met vriendelijke groet,
Klantenservice

### de
Hallo,

Die Lieferzeit beträgt {{delivery_days}} Werktage nach Zahlungseingang. Einen festen Liefertermin können wir nicht nennen.

Viele Grüße
Kundenservice

### en
Hello,

Delivery takes {{delivery_days}} working days after we receive your payment. We cannot give a fixed delivery date.

Kind regards,
Customer service

## order-status-link
Source: signed order links (`ORDER_LINK_SECRET`), `docs/org/reports/PROMPT-009-015/wave-2c-handover.md`; `support/draft.ts` `verify` phrase.

### nl
Hallo,

Je ziet de status van je bestelling via de beveiligde link in je orderbevestiging. Voor details over een specifieke bestelling vragen we je te reageren via die link, zodat we de bestelling eerst kunnen controleren.

Met vriendelijke groet,
Klantenservice

### de
Hallo,

Den Status deiner Bestellung siehst du über den sicheren Link in deiner Bestellbestätigung. Für Details zu einer bestimmten Bestellung antworte bitte über diesen Link, damit wir die Bestellung zuerst prüfen können.

Viele Grüße
Kundenservice

### en
Hello,

You can see the status of your order through the secure link in your order confirmation. For details about a specific order, please reply through that link so that we can verify the order first.

Kind regards,
Customer service

## cancel-request
Source: `apps/storefront/i18n/{nl,de}.ts` `service.cancelIntro` and `service.outcomes.notCancellable`. Cancelling is a request that a person reviews; the macro does not say it was granted.

### nl
Hallo,

Je kunt een annulering aanvragen op de pagina Bestelling annuleren in onze winkel. Het is een verzoek: een medewerker beoordeelt het en e-mailt je het resultaat. Is je pakket al onderweg of bezorgd, dan kan annuleren niet meer en vraag je een retour aan.

Met vriendelijke groet,
Klantenservice

### de
Hallo,

Du kannst auf der Seite Bestellung stornieren in unserem Shop eine Stornierung anfragen. Das ist eine Anfrage: Eine Kollegin oder ein Kollege prüft sie und schickt dir das Ergebnis per E-Mail. Ist dein Paket schon unterwegs oder zugestellt, ist eine Stornierung nicht mehr möglich; dann beantragst du eine Rücksendung.

Viele Grüße
Kundenservice

### en
Hello,

You can request a cancellation on the page Cancel order in our store. It is a request: a team member reviews it and e-mails you the result. If your parcel is already on its way or delivered, cancelling is no longer possible and you can request a return instead.

Kind regards,
Customer service

## return-how
Source: "withdrawal" and "shipping" legal pages (14 days from receipt, costs of the return, return address, report first); `apps/backend/src/lib/post-purchase/returns.ts` (`window_days` 14).

### nl
Hallo,

Je kunt binnen 14 dagen na ontvangst zonder opgave van reden herroepen. Vraag de retour aan op de pagina Bestelling retourneren of laat ons duidelijk weten dat je herroept, en stuur pas daarna iets terug. Retouradres: {{return_address}}. De directe kosten van de terugzending zijn voor jouw rekening.

Met vriendelijke groet,
Klantenservice

### de
Hallo,

Du kannst innerhalb von 14 Tagen nach Erhalt ohne Angabe von Gründen widerrufen. Melde die Rücksendung auf der Seite Bestellung zurücksenden an oder teile uns eindeutig mit, dass du widerrufst, und schicke erst danach etwas zurück. Rücksendeadresse: {{return_address}}. Die unmittelbaren Kosten der Rücksendung trägst du.

Viele Grüße
Kundenservice

### en
Hello,

You can withdraw from your purchase within 14 days of receiving the goods without giving a reason. Please request the return on the page Return order or tell us clearly that you withdraw, and send the goods back only after that. Return address: {{return_address}}. You bear the direct cost of the return shipment.

Kind regards,
Customer service

## refund-timing
Source: "withdrawal" legal pages (Folgen des Widerrufs). States the legal rule only; whether and how much to refund in a case is decided by a person in the admin, never by this text.

### nl
Hallo,

Volgens de regels voor herroeping vergoeden wij betalingen, inclusief standaardverzendkosten, uiterlijk binnen 14 dagen nadat wij je herroeping hebben ontvangen, met hetzelfde betaalmiddel. Wij mogen wachten tot wij de goederen terug hebben of je bewijs van terugzending hebt gegeven. Elk verzoek wordt door een medewerker beoordeeld.

Met vriendelijke groet,
Klantenservice

### de
Hallo,

Nach den Regeln zum Widerruf erstatten wir Zahlungen, einschließlich der Standardlieferkosten, spätestens 14 Tage nach Eingang deines Widerrufs, mit demselben Zahlungsmittel. Wir können warten, bis wir die Waren zurückerhalten haben oder du den Nachweis der Rücksendung erbracht hast. Jede Anfrage prüft ein Mensch.

Viele Grüße
Kundenservice

### en
Hello,

Under the withdrawal rules, payments, including standard shipping costs, are refunded no later than 14 days after we receive your withdrawal, using the same payment method. We may wait until we have the goods back or you have shown proof of return. A team member reviews every request.

Kind regards,
Customer service

## damaged-or-wrong
Source: "shipping" legal pages (Beschädigt oder falsch geliefert). No promise of replacement or refund; a person decides.

### nl
Hallo,

Wat vervelend dat er iets niet klopt met je bestelling. Stuur ons zo snel mogelijk een e-mail op {{seller_email}}, het liefst met foto's van het artikel en de verpakking. Je wettelijke rechten blijven gelden.

Met vriendelijke groet,
Klantenservice

### de
Hallo,

Wie schade, dass mit deiner Bestellung etwas nicht stimmt. Schreibe uns bitte schnellstmöglich an {{seller_email}}, am besten mit Fotos vom Artikel und von der Verpackung. Deine gesetzlichen Rechte bleiben unberührt.

Viele Grüße
Kundenservice

### en
Hello,

We are sorry that something is wrong with your order. Please e-mail us as soon as possible at {{seller_email}}, preferably with photos of the item and the packaging. Your statutory rights remain unaffected.

Kind regards,
Customer service

## payment-methods
Source: "terms" legal pages (section 4), checkout copy in `apps/storefront/i18n/{nl,de}.ts`. The accepted methods are not listed in the repository, so the macro does not name any.

### nl
Hallo,

Je betaalt op de beveiligde betaalpagina van Stripe. Welke betaalmethoden beschikbaar zijn, zie je daar. Wij ontvangen geen kaartgegevens. Alle prijzen zijn in euro en inclusief btw.

Met vriendelijke groet,
Klantenservice

### de
Hallo,

Du zahlst auf der gesicherten Zahlungsseite von Stripe. Welche Zahlungsarten verfügbar sind, siehst du dort. Wir erhalten keine Kartendaten. Alle Preise sind in Euro und enthalten die gesetzliche MwSt.

Viele Grüße
Kundenservice

### en
Hello,

You pay on the secure Stripe payment page, where you can see which payment methods are available. We do not receive card details. All prices are in euro and include VAT.

Kind regards,
Customer service

## privacy-request
Source: `apps/storefront/i18n/{nl,de}.ts` `service.privacyIntro`; `docs/operations/data-retention.md` (orders kept for legal bookkeeping, up to 10 years). Acknowledges only; the privacy-request procedure and its legal deadline are handled by a person.

### nl
Hallo,

Je kunt inzage in of verwijdering van je gegevens aanvragen op de pagina Privacyverzoek. We controleren eerst of het verzoek van jou komt en e-mailen je daarna. Gegevens die we volgens het handels- en belastingrecht moeten bewaren (tot 10 jaar), verwijderen we niet eerder.

Met vriendelijke groet,
Klantenservice

### de
Hallo,

Du kannst Auskunft über deine Daten oder ihre Löschung auf der Seite Datenschutzanfrage beantragen. Wir prüfen zuerst, ob die Anfrage von dir kommt, und schreiben dir danach per E-Mail. Daten, die wir nach Handels- und Steuerrecht aufbewahren müssen (bis zu 10 Jahre), löschen wir nicht früher.

Viele Grüße
Kundenservice

### en
Hello,

You can request access to your data or its deletion on the page Privacy request. We first check that the request comes from you and then e-mail you. Data that we must keep under commercial and tax law (up to 10 years) is not deleted earlier.

Kind regards,
Customer service

## verify-identity
Source: `support/draft.ts` `verify` phrase; `docs/operations/support-handoff.md` (`identity_uncertain`). Never share order details before verification.

### nl
Hallo,

Om je te kunnen helpen, moeten we eerst controleren dat de bestelling van jou is. Reageer daarvoor via de beveiligde link in je orderbevestiging.

Met vriendelijke groet,
Klantenservice

### de
Hallo,

Damit wir dir helfen können, müssen wir zuerst prüfen, dass die Bestellung von dir ist. Antworte dafür bitte über den sicheren Link in deiner Bestellbestätigung.

Viele Grüße
Kundenservice

### en
Hello,

To help you, we first need to check that the order is yours. Please reply through the secure link in your order confirmation.

Kind regards,
Customer service
