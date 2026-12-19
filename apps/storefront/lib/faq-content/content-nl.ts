import type { LegalDoc } from "../legal-content/types"
import type { Seller } from "../legal-content/seller"

// Veelgestelde vragen (NL). B166-01. Alleen regels die al in de code of de
// juridische teksten staan; elke vraag noemt zijn bron. Geen beloftes over
// datums of terugbetalingen. Concept: dezelfde juridische review als lib/legal.
// Registers: "je", zoals de andere teksten.
export function nlFaq(s: Seller): LegalDoc {
  return {
    sections: [
      {
        // bron: apps/backend/src/lib/markets/shipping.ts (SHIPPING_RATES nl), lib/legal-content/content-nl.ts "shipping"
        heading: "Wat kost verzending?",
        paragraphs: [
          "Wij bezorgen alleen in Nederland. Verzendkosten: EUR 4,95 inclusief btw. Vanaf een bestelwaarde van EUR 50 (na kortingen) is verzending gratis.",
        ],
      },
      {
        // bron: lib/legal-content/seller.ts (LEGAL_DELIVERY_DAYS), content-nl.ts "shipping"; shipping.ts: "no delivery promise"
        heading: "Hoe lang duurt de levering?",
        paragraphs: [
          `De levertijd is ${s.deliveryDays} werkdagen na ontvangst van de betaling. Een vaste bezorgdatum kunnen wij niet toezeggen.`,
        ],
      },
      {
        // bron: docs/org/reports/PROMPT-009-015/wave-2c-handover.md (ondertekende orderlinks), content-nl.ts "cookies" (ac_orders)
        heading: "Hoe zie ik de status van mijn bestelling?",
        paragraphs: [
          "Gebruik de beveiligde link in je orderbevestiging. Daarmee zie je de status van je bestelling zonder in te loggen.",
        ],
      },
      {
        // bron: apps/storefront/i18n/nl.ts service.cancelIntro, service.outcomes.notCancellable
        heading: "Kan ik mijn bestelling annuleren?",
        paragraphs: [
          "Je kunt een annuleringsverzoek indienen op de pagina Bestelling annuleren. Het is een verzoek: wij beoordelen het en e-mailen je het resultaat. Is je pakket al onderweg of bezorgd, dan kan annuleren niet meer en vraag je een retour aan.",
        ],
      },
      {
        // bron: content-nl.ts "withdrawal" en "shipping"; apps/backend/src/lib/post-purchase/returns.ts (window_days 14)
        heading: "Hoe retourneer ik iets?",
        paragraphs: [
          "Je kunt binnen 14 dagen na ontvangst zonder opgave van reden herroepen. Dien een verzoek in via de pagina Bestelling retourneren of mail ons duidelijk dat je herroept. Meld een retour eerst voordat je iets terugstuurt.",
          `Retouradres: ${s.returnAddress}. De directe kosten van terugzending zijn voor jouw rekening.`,
        ],
      },
      {
        // bron: content-nl.ts "withdrawal" (Gevolgen van herroeping); service.returnIntro
        heading: "Wanneer krijg ik mijn geld terug?",
        paragraphs: [
          "Bij herroeping betalen wij alle betalingen, inclusief standaardverzendkosten, onverwijld en uiterlijk binnen 14 dagen na ontvangst van je herroeping terug, met hetzelfde betaalmiddel. Wij mogen wachten tot wij de goederen terug hebben of je bewijs van terugzending hebt gegeven. Een persoon beoordeelt elk verzoek; er wordt niets automatisch teruggestort.",
        ],
      },
      {
        // bron: content-nl.ts "shipping" (Beschadigd of onjuist geleverd)
        heading: "Mijn pakket is beschadigd of niet wat ik besteld heb",
        paragraphs: [
          `Meld dit zo snel mogelijk via ${s.email}, het liefst met foto's. Je wettelijke rechten blijven gelden.`,
        ],
      },
      {
        // bron: content-nl.ts "terms" (4. Betaling) en "privacy"; i18n/nl.ts checkout (beveiligde betaalpagina van Stripe)
        heading: "Hoe kan ik betalen?",
        paragraphs: [
          "Je betaalt op de beveiligde betaalpagina van Stripe; de beschikbare betaalmethoden zie je daar. Wij ontvangen geen kaartgegevens. Alle prijzen zijn in euro en inclusief btw.",
        ],
      },
      {
        // bron: apps/storefront/i18n/nl.ts service.privacyIntro; content-nl.ts "privacy" (Bewaartermijn); docs/operations/data-retention.md
        heading: "Hoe vraag ik inzage in of verwijdering van mijn gegevens?",
        paragraphs: [
          "Gebruik de pagina Privacyverzoek. Wij controleren eerst of het verzoek van jou komt en e-mailen je daarna. Gegevens die wij volgens het handels- en belastingrecht moeten bewaren (tot 10 jaar), verwijderen wij niet eerder.",
        ],
      },
      {
        // bron: lib/legal-content/seller.ts (LEGAL_SELLER_EMAIL)
        heading: "Hoe bereik ik de klantenservice?",
        paragraphs: [`Mail naar ${s.email}.`],
      },
    ],
  }
}
