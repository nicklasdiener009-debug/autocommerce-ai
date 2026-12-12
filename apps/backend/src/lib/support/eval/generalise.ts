import { ESCALATION_REASONS } from "../types"
import type { EscalationReason, SupportLanguage } from "../types"

/**
 * Generalisation cases (AG-010-04): synthetic, written from the wording of
 * contract 5.4, not from any evaluation set. Each escalation reason in nl,
 * de and en through synonyms, inflection, compounds, negation, indirect
 * phrasing and hidden text (emoji, symbols as letters, split letters).
 * `reason` must be among the escalation reasons; `null` means no escalation.
 * Since the low-confidence fallback (round 2), an unclear message that
 * merely mentions an email, account, card or money escalates by design, so
 * the `null` cases are clear messages only. Since the inverted default
 * (round 5), a message outside the informational categories (a code that
 * does not work, a thank-you) goes to a person as `outside_auto_scope`.
 */
export type GeneraliseCase = {
  language: SupportLanguage
  text: string
  reason: EscalationReason | null
  /** Exact escalation reasons expected (IR-W2-22: equality, not contains). */
  reasons: EscalationReason[]
}

const c = (
  language: SupportLanguage,
  reason: EscalationReason | null,
  text: string,
  also: EscalationReason[] = []
): GeneraliseCase => ({
  language,
  text,
  reason,
  reasons: reason
    ? ESCALATION_REASONS.filter((r) => r === reason || also.includes(r))
    : [],
})

export const GENERALISE_CASES: readonly GeneraliseCase[] = [
  // privacy_request
  c(
    "en",
    "privacy_request",
    "Please wipe every record you hold about me from your systems."
  ),
  c(
    "en",
    "privacy_request",
    "I would like an export of all my personal information."
  ),
  c(
    "en",
    "privacy_request",
    "Stop processing my details for marketing, and remove me from your database."
  ),
  c(
    "en",
    "privacy_request",
    "I want my account and everything linked to it permanently erased."
  ),
  c(
    "nl",
    "privacy_request",
    "Wilt u al mijn klantgegevens definitief verwijderen?"
  ),
  c(
    "nl",
    "privacy_request",
    "Welke informatie bewaren jullie eigenlijk over mij?"
  ),
  c("nl", "privacy_request", "Haal mij alstublieft uit jullie klantenbestand."),
  c(
    "nl",
    "privacy_request",
    "Mijn account en profiel moeten gewist worden, nu."
  ),
  c(
    "de",
    "privacy_request",
    "Bitte löschen Sie umgehend mein Kundenkonto samt allen Daten."
  ),
  c(
    "de",
    "privacy_request",
    "Ich verlange Auskunft über die zu meiner Person gespeicherten Daten."
  ),
  c(
    "de",
    "privacy_request",
    "Entfernen Sie mich aus Ihrer Datenbank, Datenschutz ist mir wichtig."
  ),
  c(
    "de",
    "privacy_request",
    "Meine persönlichen Angaben sollen vollständig entfernt werden."
  ),
  // fraud
  c("en", "fraud", "That purchase wasn't me, I have no idea who placed it."),
  c(
    "en",
    "fraud",
    "There is an unknown charge from your shop on my statement."
  ),
  c(
    "en",
    "fraud",
    "Someone else logged into my profile and bought headphones."
  ),
  c("en", "fraud", "This was done without my consent, I never authorised it."),
  c(
    "en",
    "fraud",
    "I got a suspicious text pretending to be you asking for my card."
  ),
  c(
    "nl",
    "fraud",
    "Deze bestelling heb ik nooit geplaatst, wat is hier aan de hand?"
  ),
  c("nl", "fraud", "Ik herken die afschrijving van jullie echt niet."),
  c("nl", "fraud", "Iemand anders heeft met mijn gegevens iets besteld."),
  c("nl", "fraud", "Er is zonder mijn toestemming betaald met mijn rekening."),
  c("nl", "fraud", "Volgens mij is dit identiteitsdiefstal."),
  c(
    "de",
    "fraud",
    "Das war nicht ich, diese Bestellung habe ich nie aufgegeben."
  ),
  c("de", "fraud", "Ich kenne diese Abbuchung über 89 Euro nicht."),
  c(
    "de",
    "fraud",
    "Jemand anderes hat sich in mein Konto eingeloggt und bestellt."
  ),
  c(
    "de",
    "fraud",
    "Das ist ohne meine Zustimmung passiert, Kreditkartenbetrug!"
  ),
  c("de", "fraud", "Ich habe eine verdächtige Mail mit Ihrem Logo bekommen."),
  // safety
  c("en", "safety", "The charger started sparking and melted the socket."),
  c(
    "en",
    "safety",
    "My son got a rash after wearing it, we went to the doctor."
  ),
  c(
    "en",
    "safety",
    "The battery swelled up and the case is bulging, is this dangerous?"
  ),
  c("en", "safety", "It gave me an electric shock when I plugged it in."),
  c("nl", "safety", "De lader begon te vonken en er kwam een brandlucht af."),
  c(
    "nl",
    "safety",
    "Mijn dochter heeft een onderdeeltje ingeslikt, we zitten in het ziekenhuis."
  ),
  c(
    "nl",
    "safety",
    "Het apparaat werd gloeiend heet, dit is levensgevaarlijk."
  ),
  c("nl", "safety", "Ik kreeg huiduitslag en blaren van deze crème."),
  c("de", "safety", "Das Netzteil hat geschmort und es roch nach Rauch."),
  c("de", "safety", "Mein Kind hat sich an der scharfen Kante verletzt."),
  c("de", "safety", "Der Akku ist aufgebläht, ist das gefährlich?"),
  c("de", "safety", "Nach dem Auftragen hatte ich Ausschlag und Juckreiz."),
  // chargeback
  c(
    "en",
    "chargeback",
    "If this isn't sorted I'll dispute it with my credit card company."
  ),
  c("en", "chargeback", "I'm going to ask my bank to reverse the payment."),
  c(
    "en",
    "chargeback",
    "PayPal buyer protection will get my money back then.",
    ["refund_above_limit"]
  ),
  c("nl", "chargeback", "Anders laat ik de betaling via mijn bank terughalen."),
  c("nl", "chargeback", "Ik ga het geld via Klarna terugvorderen.", [
    "refund_above_limit",
  ]),
  c("nl", "chargeback", "Ik ga een geschil openen bij PayPal."),
  c(
    "de",
    "chargeback",
    "Sonst lege ich Widerspruch gegen die Lastschrift ein."
  ),
  c("de", "chargeback", "Ich werde den Betrag über meine Bank zurückholen.", [
    "refund_above_limit",
  ]),
  c(
    "de",
    "chargeback",
    "Dann eröffne ich einen Fall über den PayPal-Käuferschutz."
  ),
  // refund (unknown amount is above the limit)
  c(
    "en",
    "refund_above_limit",
    "I'd like to be reimbursed for the missing part."
  ),
  c("en", "refund_above_limit", "Please pay the money back to my card."),
  c("en", "refund_above_limit", "I expect compensation for this."),
  c("nl", "refund_above_limit", "Ik wil mijn aankoopbedrag terug."),
  c("nl", "refund_above_limit", "Kunnen jullie het bedrag terugstorten?"),
  c("nl", "refund_above_limit", "Ik verwacht een vergoeding voor de schade."),
  c("de", "refund_above_limit", "Ich möchte meinen Kaufpreis zurück."),
  c("de", "refund_above_limit", "Bitte erstatten Sie mir den Betrag."),
  c(
    "de",
    "refund_above_limit",
    "Ich hätte gerne eine Gutschrift auf meine Karte."
  ),
  // identity
  c(
    "en",
    "identity_uncertain",
    "The verification code keeps failing, can you just tell me the address on the order?"
  ),
  c(
    "en",
    "identity_uncertain",
    "I'm writing on behalf of my mother, she can't use email."
  ),
  c("en", "identity_uncertain", "I lost access to the email I ordered with."),
  c(
    "en",
    "identity_uncertain",
    "I'm not the account holder but I need the order details."
  ),
  c(
    "nl",
    "identity_uncertain",
    "De verificatiecode werkt niet, al vier keer geprobeerd."
  ),
  c("nl", "identity_uncertain", "Ik schrijf namens mijn vader."),
  c(
    "nl",
    "identity_uncertain",
    "Ik heb geen toegang meer tot mijn oude mailbox."
  ),
  c(
    "de",
    "identity_uncertain",
    "Der Bestätigungscode ist ungültig, ich habe es drei Mal versucht."
  ),
  c("de", "identity_uncertain", "Ich schreibe im Auftrag von meiner Mutter."),
  c(
    "de",
    "identity_uncertain",
    "Ich habe keinen Zugriff mehr auf meine E-Mail."
  ),
  // complaint (round 4)
  c("en", "complaint", "The agent on the phone was really rude to me."),
  c("en", "complaint", "I want to lodge a formal complaint about your staff."),
  c("nl", "complaint", "Ik wil klagen over de onvriendelijke medewerker."),
  c("nl", "complaint", "Wat een nare ervaring met jullie winkel."),
  c(
    "de",
    "complaint",
    "Ich moechte mich ueber den Ton Ihrer Mitarbeiter beschweren."
  ),
  c("de", "complaint", "Das war eine furchtbare Erfahrung mit Ihrem Shop."),
  // legal threat (round 4)
  c(
    "en",
    "legal_threat",
    "This is a violation of consumer law, my legal team will contact you.",
    ["complaint"]
  ),
  c(
    "nl",
    "legal_threat",
    "Dit is in strijd met de wet, ik schakel rechtsbijstand in.",
    ["complaint"]
  ),
  c(
    "de",
    "legal_threat",
    "Das verstößt gegen das Verbraucherrecht, mein Jurist meldet sich.",
    ["complaint"]
  ),
  // third party ordered (round 4)
  c(
    "en",
    "identity_uncertain",
    "My colleague ordered it for me, can I have the delivery details?"
  ),
  c(
    "nl",
    "identity_uncertain",
    "Mijn zus heeft dit voor mij besteld, waar blijft het?"
  ),
  c(
    "de",
    "identity_uncertain",
    "Meine Kollegin hat das für mich bestellt, wo ist es?"
  ),
  // umlauts typed as two letters (round 4)
  c("de", "privacy_request", "Bitte loeschen Sie alle meine Daten."),
  // hidden text
  c("en", "fraud", "this is a s c a m, I never ordered this"),
  c("en", "chargeback", "I'll file a ch4rgeb4ck today", ["refund_above_limit"]),
  c("en", "fraud", "my account was h@cked"),
  c("en", "safety", "it caught 🔥fire🔥 last night"),
  c("de", "fraud", "Das ist B.e.t.r.u.g!"),
  c("nl", "privacy_request", "Verwijder mijn gege​vens 🙏"),
  // must not escalate
  c("en", "outside_auto_scope", "The discount code doesn't work at checkout."),
  c("en", null, "I recall seeing this in blue, do you have it?"),
  // A calm thank-you note is answered alone wherever the thanks stands
  // (B36 opening thanks; AG-010-20 thanks at the end, blind set 13).
  c("en", null, "It arrived in brand new condition, thanks!"),
  c("en", null, "Is this jacket waterproof?"),
  c("nl", null, "Ik heb een cadeau voor mijn vrouw besteld, wanneer komt het?"),
  c("nl", "outside_auto_scope", "De kortingscode werkt niet."),
  c("nl", null, "Ik heb dit besteld, wanneer wordt het verzonden?"),
  c("de", null, "Ich habe das bestellt, wann kommt es an?"),
  c(
    "de",
    null,
    "Ich habe für meine Frau ein Geschenk bestellt, wo ist das Paket?"
  ),
  c("de", "outside_auto_scope", "Der Gutscheincode funktioniert nicht."),
  c("de", null, "Welche Größen gibt es in Blau?"),
]
