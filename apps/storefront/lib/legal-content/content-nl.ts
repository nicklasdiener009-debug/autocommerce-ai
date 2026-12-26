import type { Seller } from "./seller"
import type { LegalPage } from "../legal"
import type { LegalDoc } from "./types"

// Concept (draft): lawyer check required before any real sale.
export function nlDoc(slug: LegalPage, s: Seller): LegalDoc {
  const contact = `${s.name}, ${s.address}, e-mail ${s.email}, telefoon ${s.phone}`
  switch (slug) {
    case "imprint":
      return {
        sections: [
          {
            heading: "Verkoper",
            paragraphs: [s.name, s.address],
            items: [
              `E-mail: ${s.email}`,
              `Telefoon: ${s.phone}`,
              `KvK-nummer: ${s.kvk}`,
              `Btw-identificatienummer: ${s.vatId}`,
            ],
          },
          {
            heading: "Vertegenwoordigd door",
            paragraphs: [s.representative],
          },
          {
            heading: "Handelsregister",
            paragraphs: [s.register],
          },
        ],
      }
    case "terms":
      return {
        sections: [
          {
            heading: "1. Verkoper en toepassing",
            paragraphs: [
              `Deze algemene voorwaarden gelden voor alle bestellingen in deze webwinkel. Verkoper: ${contact}.`,
              "Afwijkende voorwaarden van de koper zijn niet van toepassing.",
            ],
          },
          {
            heading: "2. Aanbod en prijzen",
            paragraphs: [
              "Alle prijzen zijn in euro en inclusief btw. Verzendkosten worden voor het plaatsen van de bestelling getoond.",
              "Het aanbod is vrijblijvend zolang de voorraad strekt. Kennelijke vergissingen binden ons niet.",
            ],
          },
          {
            heading: "3. Totstandkoming van de overeenkomst",
            paragraphs: [
              "De overeenkomst komt tot stand wanneer wij je bestelling bevestigen. Direct na het bestellen ontvang je een ontvangstbevestiging per e-mail.",
              "Zo bestel je: (1) je legt artikelen in je winkelwagen; (2) bij de kassa vul je je contact- en bezorggegevens in en zie je het overzicht met artikelen, verzendkosten en totaalprijs; (3) met de knop „Bestelling met betalingsverplichting” plaats je je bestelling; (4) je betaalt op de beveiligde betaalpagina van Stripe.",
              "Invoerfouten herstellen: tot je op „Bestelling met betalingsverplichting” klikt, kun je alle velden aanpassen en in je winkelwagen artikelen en aantallen wijzigen of verwijderen. Onjuiste invoer laten we je zien voordat je verzendt.",
              "Wij bewaren de overeenkomst (je bestelgegevens en deze voorwaarden). Je bestelgegevens, onze bedrijfsgegevens, de informatie over het herroepingsrecht en het modelformulier sturen we je met de orderbevestiging per e-mail. Deze voorwaarden kun je voor en na je bestelling altijd op deze pagina bekijken, opslaan en afdrukken.",
              "De overeenkomst wordt in het Nederlands gesloten. Wij zijn niet aangesloten bij een gedragscode.",
            ],
          },
          {
            heading: "4. Betaling",
            paragraphs: [
              "Je betaalt via de beveiligde betaalpagina van Stripe. Betaling is direct verschuldigd bij het bestellen.",
              `Geaccepteerde betaalmethoden: ${s.paymentMethods}.`,
            ],
          },
          {
            heading: "5. Levering",
            paragraphs: [
              "Zie de pagina Verzending en retour voor verzendgebied, kosten en levertijd.",
            ],
          },
          {
            heading: "6. Herroepingsrecht",
            paragraphs: [
              "Als consument mag je binnen 14 dagen zonder opgave van reden herroepen. Zie de pagina Herroepingsrecht met modelformulier.",
            ],
          },
          {
            heading: "7. Conformiteit en garantie",
            paragraphs: [
              "Wij leveren zaken die voldoen aan de overeenkomst. Je hebt altijd recht op de wettelijke garantie: een product moet doen wat je er redelijkerwijs van mag verwachten (conformiteit). De wettelijke rechten bij non-conformiteit blijven onverkort gelden, ook naast een eventuele extra garantie.",
            ],
          },
          {
            heading: "8. Klachten",
            paragraphs: [
              `Klachten kun je indienen via ${s.email}. Wij reageren binnen 14 dagen.`,
            ],
          },
          {
            heading: "9. Toepasselijk recht",
            paragraphs: [
              "Nederlands recht is van toepassing. Dwingende consumentenbescherming van het land waar je woont blijft gelden.",
            ],
          },
        ],
      }
    case "privacy":
      return {
        sections: [
          {
            heading: "Verwerkingsverantwoordelijke",
            paragraphs: [contact],
          },
          {
            heading: "Welke gegevens verwerken wij en waarom",
            paragraphs: [
              "Bij een bestelling verwerken we naam, e-mailadres, bezorg- en factuuradres en de bestelgegevens. Grondslag: uitvoering van de overeenkomst (art. 6 lid 1 sub b AVG) en wettelijke bewaarplicht (sub c).",
              "Een nieuwsbriefinschrijving verwerken we alleen met jouw toestemming (sub a), via dubbele bevestiging. Je kunt je altijd afmelden.",
              "Betaalgegevens worden door Stripe verwerkt; wij ontvangen geen kaartgegevens.",
              "Als je ons schrijft (vragen, annulering, retour, herroeping, privacyverzoeken), verwerken we je gegevens om je verzoek af te handelen en je rechten na te komen (sub b en sub c).",
              "Bij een bezoek aan de winkel verwerkt onze server technisch noodzakelijke gegevens (IP-adres, tijdstip, opgevraagde pagina) om de winkel veilig en stabiel te laten werken. Grondslag: ons gerechtvaardigd belang bij een veilige werking (sub f). Deze logbestanden bewaren we niet langer dan nodig.",
              "De gegevens bij de kassa hebben we nodig om de overeenkomst te sluiten en uit te voeren. Zonder deze gegevens kunnen we je bestelling niet aannemen. Wij nemen geen geautomatiseerde besluiten in de zin van art. 22 AVG en maken geen profielen.",
            ],
          },
          {
            heading: "Ontvangers",
            paragraphs: [
              "Betaaldienstverlener (Stripe), vervoerder en leveranciers die de zaken rechtstreeks naar je sturen (alleen naam en bezorgadres), hosting- en e-mailleveranciers als verwerkers. Doorgifte buiten de EER alleen op basis van een adequaatheidsbesluit van de Europese Commissie of EU-modelcontractbepalingen (art. 45, 46 AVG); een kopie van de waarborgen krijg je op verzoek.",
            ],
          },
          {
            heading: "Bewaartermijn",
            paragraphs: [
              "Bestelgegevens bewaren we zolang de wet voor de administratie vereist (in Nederland 7 jaar), overige gegevens niet langer dan nodig.",
            ],
          },
          {
            heading: "Jouw rechten",
            paragraphs: [
              `Je hebt recht op inzage, correctie, verwijdering, beperking, overdraagbaarheid en bezwaar. Stuur je verzoek naar ${s.email}. Je kunt ook klagen bij de Autoriteit Persoonsgegevens of bij de toezichthouder in het land waar je woont.`,
              "Toestemming (bijvoorbeeld voor de nieuwsbrief) kun je altijd intrekken; dat geldt voor de toekomst en de verwerking daarvoor blijft rechtmatig.",
              "Recht van bezwaar: verwerken we gegevens op basis van ons gerechtvaardigd belang (sub f), dan kun je daartegen op grond van je specifieke situatie altijd bezwaar maken (art. 21 AVG).",
            ],
          },
        ],
      }
    case "withdrawal":
      return {
        sections: [
          {
            heading: "Herroepingsrecht",
            paragraphs: [
              "Je hebt het recht om binnen 14 dagen zonder opgave van redenen deze overeenkomst te herroepen.",
              "De herroepingstermijn verstrijkt 14 dagen na de dag waarop jij, of een door jou aangewezen derde (niet de vervoerder), de zaken fysiek in bezit krijgt. Bij meerdere zaken in één bestelling die apart worden geleverd: de dag van de laatste zaak.",
              `Om je herroepingsrecht uit te oefenen moet je ons, ${contact}, met een duidelijke verklaring (bijvoorbeeld een e-mail) op de hoogte stellen van je beslissing. Je mag het modelformulier op de pagina Modelformulier voor herroeping gebruiken, maar dat is niet verplicht. Je kunt ook online herroepen via „Overeenkomst herroepen” onderaan elke pagina; we bevestigen de ontvangst dan direct per e-mail.`,
              "Om de herroepingstermijn na te leven, volstaat het dat je je mededeling over de uitoefening van het herroepingsrecht verzendt voordat de herroepingstermijn is verstreken.",
            ],
          },
          {
            heading: "Gevolgen van herroeping",
            paragraphs: [
              "Als je de overeenkomst herroept, betalen we alle betalingen die we van je hebben ontvangen, inclusief leveringskosten (met uitzondering van extra kosten doordat je een duurdere leveringswijze dan onze goedkoopste standaardlevering hebt gekozen), onverwijld en uiterlijk 14 dagen nadat we je herroeping hebben ontvangen terug. We betalen terug met hetzelfde betaalmiddel dat je voor de oorspronkelijke transactie hebt gebruikt, tenzij je uitdrukkelijk anders hebt ingestemd; in geen geval worden je voor die terugbetaling kosten in rekening gebracht.",
              "Wij mogen wachten met terugbetalen tot we de zaken hebben teruggekregen of tot je hebt aangetoond dat je de zaken hebt teruggezonden, als dat eerder is.",
              `Stuur de zaken onverwijld en in ieder geval uiterlijk 14 dagen na de dag waarop je ons je herroeping hebt meegedeeld terug naar: ${s.returnAddress}. Je bent op tijd als je de zaken terugstuurt voordat de termijn van 14 dagen is verstreken. De directe kosten van terugzending zijn voor jouw rekening. Je betaalt alleen voor waardevermindering door gebruik dat verder gaat dan nodig om aard en werking vast te stellen.`,
            ],
          },
          {
            heading: "Uitzonderingen",
            paragraphs: [
              "Het herroepingsrecht geldt niet voor onder meer zaken die op maat zijn gemaakt of duidelijk persoonlijk zijn, snel bederfelijke zaken en verzegelde zaken die om gezondheids- of hygiënische redenen niet geretourneerd kunnen worden nadat de verzegeling is verbroken.",
            ],
          },
        ],
      }
    case "withdrawal-form":
      return {
        sections: [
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
        ],
      }
    case "shipping":
      return {
        sections: [
          {
            heading: "Verzending",
            paragraphs: [
              "Wij bezorgen alleen in Nederland. Verzendkosten (incl. btw): EUR 4,95, gratis vanaf een bestelwaarde van EUR 50.",
              `Levertijd: ${s.deliveryDays} werkdagen na ontvangst van de betaling.`,
            ],
          },
          {
            heading: "Retour",
            paragraphs: [
              "Je kunt binnen 14 dagen na ontvangst retourneren, zie Herroepingsrecht. De directe kosten van terugzending zijn voor jouw rekening.",
              `Retouradres: ${s.returnAddress}. Meld een retour graag eerst via ${s.email}; dat helpt ons, maar het is geen voorwaarde voor je herroeping.`,
            ],
          },
          {
            heading: "Beschadigd of onjuist geleverd",
            paragraphs: [
              `Meld dit zo snel mogelijk via ${s.email}, met foto's. Je wettelijke rechten blijven gelden.`,
            ],
          },
        ],
      }
    case "cookies":
      return {
        sections: [
          {
            heading: "Welke cookies gebruiken wij",
            paragraphs: [
              "Deze winkel gebruikt alleen strikt noodzakelijke cookies (artikel 11.7a Telecommunicatiewet). Er zijn geen tracking-, analyse- of advertentiecookies, dus er is geen toestemming nodig en geen cookiebanner.",
            ],
            items: [
              "ac_cart: onthoudt je winkelwagen (30 dagen).",
              "ac_locale: onthoudt je taal- en marktkeuze (1 jaar).",
              "ac_orders: onthoudt welke bestellingen je in deze browser hebt geplaatst (30 dagen).",
              "ac_order_…: laat je de status van je eigen bestelling zien (30 dagen).",
            ],
          },
          {
            heading: "Betaalpagina",
            paragraphs: [
              "Op de betaalpagina van Stripe gelden de cookies en het privacybeleid van Stripe.",
            ],
          },
        ],
      }
  }
}
