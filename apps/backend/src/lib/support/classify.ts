import type {
  Classification,
  SupportCategory,
  SupportLanguage,
  SupportPriority,
  SupportSignal,
} from "./types"

/**
 * Deterministic classifier (commerce-operations.md 5.4, frozen v1). Keyword
 * and pattern rules per language over normalised text; no AI, no network.
 * Customer text is only matched, never executed or followed.
 *
 * Score = number of matching patterns per category; the highest score wins,
 * ties go to the earlier entry of CATEGORY_PRIORITY. Confidence is `high`
 * only when one category scores strictly more than every other.
 */

export const CLASSIFIER_VERSION = "support-classifier-v1"

/** Longest text the classifier reads; the rest is ignored. */
export const MAX_CLASSIFY_CHARS = 20_000

/**
 * Invisible characters that can split a keyword without changing how it
 * looks (SEC-0915-05): every format character (\p{Cf}: zero-width space,
 * joiners, soft hyphen, word joiner, bidi controls, BOM), the combining
 * grapheme joiner, Hangul fillers and variation selectors.
 */
const INVISIBLE =
  /[\p{Cf}\u034f\u115f\u1160\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu
const INVISIBLE_TEST = new RegExp(INVISIBLE.source, "u")

/**
 * Cyrillic and Greek letters that look like Latin ones (lower case, after
 * NFKC and toLowerCase). Folded so "сhargeback" with a Cyrillic с still
 * matches. The texts are nl, de or en, so these letters have no other use.
 */
const CONFUSABLES: Readonly<Record<string, string>> = {
  а: "a",
  в: "b",
  с: "c",
  ԁ: "d",
  е: "e",
  н: "h",
  і: "i",
  ј: "j",
  к: "k",
  ӏ: "l",
  м: "m",
  о: "o",
  р: "p",
  ѕ: "s",
  т: "t",
  у: "y",
  х: "x",
  ү: "y",
  α: "a",
  β: "b",
  ε: "e",
  η: "n",
  ι: "i",
  κ: "k",
  ν: "v",
  ο: "o",
  ρ: "p",
  τ: "t",
  υ: "u",
  χ: "x",
}
const CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLES).join("")}]`, "gu")
const MIXED_SCRIPT = new RegExp(
  `[a-z][${Object.keys(CONFUSABLES).join("")}]|[${Object.keys(CONFUSABLES).join("")}][a-z]`,
  "u"
)

/**
 * Lower case, compatibility forms folded (NFKC: full-width, ligatures),
 * invisible characters removed, look-alike letters folded, accents removed
 * (ä → a, ß → ss), whitespace collapsed.
 */
export function normalise(text: string): string {
  // Invisible characters, combining marks and runs of whitespace go before
  // the cap, so padding cannot push a keyword past it (review of 759654d).
  return text
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/\s+/g, " ")
    .slice(0, MAX_CLASSIFY_CHARS)
    .toLowerCase()
    .replace(CONFUSABLE_RE, (ch) => CONFUSABLES[ch] ?? ch)
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[’`´]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * Emoji sequences legitimately use format characters: zero-width joiners,
 * variation selectors, skin-tone modifiers, keycaps and tag characters
 * (subdivision flags). They are removed before looking for hidden text.
 */
const EMOJI_SEQUENCE =
  /(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\ufe0f?\u20e3)(?:[\ufe0e\ufe0f\u20e3\p{Emoji_Modifier}\u{e0020}-\u{e007f}]|\u200d(?:\p{Extended_Pictographic}|\p{Regional_Indicator}))*/gu

export function isObfuscated(text: string): boolean {
  // The whole text is checked: padding before the cap is itself a sign.
  const t = text.replace(EMOJI_SEQUENCE, " ").normalize("NFKC")
  return INVISIBLE_TEST.test(t) || MIXED_SCRIPT.test(t.toLowerCase())
}

type Rules = Partial<Record<SupportCategory, RegExp[]>>
type SignalRules = Partial<Record<SupportSignal, RegExp[]>>

const EN: Rules = {
  order_status: [
    /\bwhere is my (order|package|parcel)\b/,
    /\border status\b/,
    /\bstatus of my order\b/,
    /\bhas my order (been )?(shipped|sent|dispatched)\b/,
    /\btrack(ing)? my order\b/,
    /\bany update on my order\b/,
  ],
  shipping: [
    /\bshipping (cost|costs|price|fee|fees|options?|methods?)\b/,
    /\bdo you (ship|deliver) to\b/,
    /\bhow long does (shipping|delivery) take\b/,
    /\bdelivery (costs?|options?|times?)\b/,
  ],
  delivery_delay: [
    /\b(still )?(has|have|had)( not|n't) (arrived|been delivered|received it)\b/,
    /\b(still )?not (yet )?(arrived|received|delivered)\b/,
    /\b(late|delayed) (order|delivery|package|parcel)\b/,
    /\b(order|package|parcel|delivery) is (late|delayed)\b/,
    /\bwaiting (for|since) .{0,20}\b(weeks?|days?)\b/,
  ],
  product_info: [
    /\b(what|which) (size|sizes|material|dimensions?|colou?rs?)\b/,
    /\bis (it|this|the product|this product) (waterproof|compatible|suitable|safe for)\b/,
    /\bmade of\b/,
    /\bproduct (details|information|specifications?)\b/,
    /\bhow (big|large|heavy|long is)\b/,
  ],
  availability: [
    /\b(back )?in stock\b/,
    /\bout of stock\b/,
    /\bavailable again\b/,
    /\bwhen (will|is) .{0,30}\bavailable\b/,
    /\brestock/,
  ],
  cancellation: [/\bcancel\b/, /\bcancell?ation\b/, /\bcancel my order\b/],
  return: [
    /\breturn (it|this|the|my|an?)\b/,
    /\bsend (it|this|them) back\b/,
    /\breturns? (policy|label|form)\b/,
    /\bwant to return\b/,
  ],
  refund: [
    /\brefund/,
    /\bmoney back\b/,
    /\breimburse/,
    /\bpay (me )?back\b/,
    /\b(give|send|return) (me )?(back )?my money\b/,
    /\bmy money (back|returned)\b/,
  ],
  damaged: [
    /\b(damaged|broken|cracked|defective|shattered)\b/,
    /\bdoes(n't| not) work\b/,
    /\bstopped working\b/,
  ],
  wrong_item: [
    /\bwrong (item|product|size|colou?r|article)\b/,
    /\bnot what i ordered\b/,
    /\b(received|got|sent me) (the |a )?wrong\b/,
    /\bdifferent (item|product) than (i )?ordered\b/,
  ],
  payment: [
    /\bpayment (failed|declined|error|problem|issue)\b/,
    /\bcharged twice\b/,
    /\bdouble charged?\b/,
    /\binvoice\b/,
    /\bhow can i pay\b/,
    /\bpayment methods?\b/,
    /\bcard (was )?declined\b/,
  ],
  complaint: [
    /\bcomplain(t)?\b/,
    /\bunacceptable\b/,
    /\b(terrible|awful|horrible|worst) (service|experience|shop|store)\b/,
    /\bvery (disappointed|dissatisfied|unhappy)\b/,
    /\bdisgrace/,
  ],
  privacy_request: [
    /\b(delete|erase|remove) (all )?(of )?my (data|personal data|account|information|details)\b/,
    /\bgdpr\b/,
    /\bright to (be forgotten|erasure|access)\b/,
    /\bwhat (personal )?data do you (have|store|hold)\b/,
    /\bdata (access|deletion|subject) request\b/,
  ],
  fraud_concern: [
    /\b(fraud|fraudulent|scam|phishing)\b/,
    /\bdid(n't| not) (place|make|order) (this|that|an?|the|any)( order)?\b/,
    /\bunauthori[sz]ed (order|payment|charge|transaction)\b/,
    /\bstolen card\b/,
    /\bsomeone (used|ordered with|has used|is using|got into) my\b/,
    /\bnever (ordered|placed|made)\b/,
    /\bdid(n't| not) order anything\b/,
    /\b(account|card) (was |has been |got )?(hacked|stolen|compromised)\b/,
  ],
}

const NL: Rules = {
  order_status: [
    /\bwaar is mijn (bestelling|pakket|pakketje)\b/,
    /\bstatus van mijn bestelling\b/,
    /\bbestelstatus\b/,
    /\bis mijn bestelling (al )?(verzonden|onderweg|verstuurd)\b/,
    /\bmijn bestelling (volgen|traceren)\b/,
  ],
  shipping: [
    /\bverzendkosten\b/,
    /\bverzend(en|ing)? (jullie )?naar\b/,
    /\bleveren jullie (ook )?(in|naar)\b/,
    /\bhoe lang duurt (de )?(verzending|levering)\b/,
    /\bverzendmethode/,
    /\blevertijd/,
  ],
  delivery_delay: [
    /\b(nog )?(steeds )?niet (aangekomen|ontvangen|geleverd|bezorgd)\b/,
    /\b(te laat|vertraagd|vertraging)\b/,
    /\bwacht (al )?.{0,15}\b(weken|dagen)\b/,
  ],
  product_info: [
    /\bwelke (maat|maten|kleur|kleuren|afmeting)/,
    /\bvan welk materiaal\b/,
    /\bis (het|dit|dit product) (waterdicht|geschikt|veilig)\b/,
    /\bgemaakt van\b/,
    /\bproductinformatie\b/,
    /\bhoe (groot|zwaar)\b/,
  ],
  availability: [
    /\b(weer )?op voorraad\b/,
    /\buitverkocht\b/,
    /\bweer (beschikbaar|leverbaar)\b/,
    /\bwanneer .{0,30}\b(beschikbaar|leverbaar)\b/,
  ],
  cancellation: [/\bannuleren\b/, /\bannulering\b/, /\bannuleer\b/],
  return: [/\bretour/, /\bterugsturen\b/, /\bterug (sturen|zenden)\b/],
  refund: [
    /\bterugbetal/,
    /\bgeld (weer )?terug\b/,
    /\brestitutie\b/,
    /\bterugstort/,
    /\bbedrag terug\b/,
  ],
  damaged: [
    /\b(beschadigd|kapot|gebroken|defect)\b/,
    /\b(is|zijn|kwam|ging|was) stuk\b/,
    /\bwerkt niet\b/,
    /\bdoet het niet\b/,
  ],
  wrong_item: [
    /\bverkeerde? (artikel|product|maat|kleur|item)\b/,
    /\bniet wat ik (heb )?besteld\b/,
    /\bander (artikel|product) (dan|ontvangen)\b/,
  ],
  payment: [
    /\bbetaling (is )?(mislukt|geweigerd|probleem)\b/,
    /\btwee keer (afgeschreven|betaald)\b/,
    /\bdubbel (afgeschreven|betaald)\b/,
    /\bfactuur\b/,
    /\bbetaalmethode/,
    /\bhoe kan ik betalen\b/,
  ],
  complaint: [
    /\bklacht\b/,
    /\bonacceptabel\b/,
    /\b(slechte|waardeloze) (service|ervaring|klantenservice)\b/,
    /\b(erg|zeer|heel) (teleurgesteld|ontevreden)\b/,
    /\bschandalig\b/,
  ],
  privacy_request: [
    /\b(verwijder|wis) (al )?mijn (gegevens|data|account|persoonsgegevens)\b/,
    /\b(op grond van|volgens|onder) de avg\b/,
    /avg[- ]?(verzoek|recht)/,
    /\bgdpr\b/,
    /\brecht op (vergetelheid|inzage)\b/,
    /\bwelke (persoons)?gegevens (hebben|bewaren) jullie\b/,
    /\binzageverzoek\b/,
  ],
  fraud_concern: [
    /\b(fraude|oplichting|phishing|frauduleus|oplichters?)\b/,
    /\b(deze|die) bestelling (heb ik )?niet geplaatst\b/,
    /\bniet door mij (geplaatst|besteld)\b/,
    /\bonbevoegde? (betaling|afschrijving)\b/,
    /\b(niets|nooit|helemaal niet) besteld\b/,
    /\biemand (heeft|zit|is) .{0,20}\b(mijn|met mijn) (account|kaart|gegevens|rekening)\b/,
    /\b(account|rekening) (is )?(gehackt|gehacked|overgenomen)\b/,
  ],
}

const DE: Rules = {
  order_status: [
    /\bwo ist meine (bestellung|lieferung|sendung|paket)\b/,
    /\bbestellstatus\b/,
    /\bstatus meiner bestellung\b/,
    /\bwurde meine bestellung (schon |bereits )?(versandt|verschickt)\b/,
    /\bsendungsverfolgung\b/,
  ],
  shipping: [
    /\bversandkosten\b/,
    /\bliefern sie (auch )?nach\b/,
    /\bversand nach\b/,
    /\bwie lange dauert (der versand|die lieferung)\b/,
    /\bversandart/,
    /\blieferzeit/,
  ],
  delivery_delay: [
    /\b(noch )?(immer )?nicht (angekommen|erhalten|geliefert|zugestellt)\b/,
    /\b(verspatet|verspatung|verzogert|verzogerung)\b/,
    /\bwarte (schon |bereits )?.{0,15}\b(wochen|tage|tagen)\b/,
  ],
  product_info: [
    /\bwelche (grosse|grossen|farbe|farben|masse|abmessung)/,
    /\baus welchem material\b/,
    /\bist (es|das|das produkt|der artikel) (wasserdicht|geeignet|kompatibel|sicher)\b/,
    /\bproduktinformation/,
    /\bwie (gross|schwer)\b/,
  ],
  availability: [
    /\b(wieder )?(auf|an) lager\b/,
    /\bausverkauft\b/,
    /\bwieder (verfugbar|lieferbar)\b/,
    /\bwann .{0,30}\b(verfugbar|lieferbar)\b/,
    /\bnicht vorratig\b/,
  ],
  cancellation: [/\bstornier/, /\babbestellen\b/],
  return: [
    /\bruck(sendung|senden)/,
    /\bzuruck(senden|schicken|geben)/,
    /\bretour/,
  ],
  refund: [
    /erstattung/,
    /\berstatten\b/,
    /\bgeld (wieder|zuruck)\b/,
    /\bmein geld\b/,
    /\bruckzahlung\b/,
    /\bzuruck ?(uberweisen|zahlen)\b/,
    /\buberweisen sie (mir )?.{0,40}\bzuruck\b/,
    /\bbetrag zuruck\b/,
  ],
  damaged: [
    /\b(beschadigt|kaputt|zerbrochen|defekt|gebrochen)\b/,
    /\bfunktioniert nicht\b/,
  ],
  wrong_item: [
    /\bfalsche[nrs]? (artikel|produkt|grosse|farbe|ware)\b/,
    /\bnicht (das|was) (ich )?bestellt\b/,
    /\banderen artikel\b/,
  ],
  payment: [
    /\bzahlung (ist )?(fehlgeschlagen|abgelehnt|problem)\b/,
    /\bdoppelt (abgebucht|bezahlt|belastet)\b/,
    /\bzweimal (abgebucht|bezahlt|belastet)\b/,
    /\brechnung\b/,
    /\bzahlungsart/,
    /\bzahlungsmethode/,
    /\bwie kann ich bezahlen\b/,
  ],
  complaint: [
    /\bbeschwerde\b/,
    /\binakzeptabel\b/,
    /\bunverschamt\b/,
    /\b(schlechter?|miserabler?) (service|kundenservice)\b/,
    /\b(sehr|total|ausserst) (enttauscht|unzufrieden)\b/,
    /\bfrechheit\b/,
  ],
  privacy_request: [
    /\bloschen sie (bitte )?(alle )?meine (daten|konto|account|personenbezogenen daten)\b/,
    /\bmeine (daten|personenbezogenen daten) (bitte )?loschen\b/,
    /\bloschung meiner daten\b/,
    /\bdsgvo\b/,
    /\bdatenauskunft\b/,
    /\brecht auf (vergessenwerden|loschung|auskunft)\b/,
    /\bwelche daten (speichern|haben) sie\b/,
  ],
  fraud_concern: [
    /\b(betrug|betruger|phishing|betrugerisch)\b/,
    /\bdiese bestellung (habe ich )?nicht (aufgegeben|getatigt)\b/,
    /\bnicht von mir (bestellt|aufgegeben)\b/,
    /\bunbefugte? (zahlung|abbuchung)\b/,
    /\b(gar nichts|nichts|nie|niemals|gar nicht) bestellt\b/,
    /\bjemand (hat )?.{0,20}\b(mein|meine|meinen) (konto|karte|kundenkonto|daten|account)\b/,
    /\b(konto|account|kundenkonto) (wurde )?(gehackt|missbraucht)\b/,
  ],
}

const RULES: Record<SupportLanguage, Rules> = { en: EN, nl: NL, de: DE }

/** Signals that do not decide the category but drive escalation (5.4). */
const SIGNAL_RULES: Record<SupportLanguage, SignalRules> = {
  en: {
    safety: [
      /\b(fire|caught fire|burn(ed|t|s)?|smok(e|ing)|explod\w*|injur\w*|hurt|chok\w*|electric shock|overheat\w*|poison\w*|allergic reaction|toxic)\b/,
    ],
    legal_threat: [
      /\b(lawyer|attorney|legal action|sue|suing|court|consumer (authority|protection)|police|ombudsman|trading standards|small claims|report (you|your (shop|store|company)) to)\b/,
    ],
    chargeback: [
      /\b(chargeback|charge back|dispute (the|this|my) (charge|payment|transaction)|reverse (the|this|my) (charge|payment|transaction))\b/,
      /\b(call|calling|contact|contacting|ask|asking|get|getting|tell|telling) my (bank|card company|credit card company)\b/,
      /\b(paypal|card) (claim|dispute)\b/,
      /\bclaw (it|the money) back\b/,
      /\b(payment|charge|card) reversal\b/,
      /\b(reverse|cancel|pull back|take back|refund) (it|the (money|payment|charge|amount)|my (money|payment)) (via|through|with|at) (paypal|my bank|the bank|my card|my credit card)\b/,
      /\b(open|opening|file|filing|raise|raising) (a )?(paypal|bank|card) (case|claim|dispute)\b/,
    ],
    urgent_wording: [
      /\b(urgent|urgently|asap|immediately|right now|as soon as possible)\b/,
    ],
  },
  nl: {
    safety: [
      /\b(vlam gevat|in brand (gevlogen|gegaan|geraakt|gestaan)|brand (ontstaan|veroorzaakt|gevaar)|verbrand\w*|rookontwikkeling|rook (komt|kwam)|ontplof\w*|gewond|letsel|verstik\w*|stroomschok|oververhit\w*|giftig|allergische reactie)\b/,
    ],
    legal_threat: [
      /\b(advocaat|rechter|rechtszaak|juridische stappen|consumentenautoriteit|acm|politie|geschillencommissie|consumentenbond|juridisch loket|klachtenloket|aangifte doen)\b/,
    ],
    chargeback: [
      /\b(chargeback|terugboeking|terugboeken|storno|betaling (laten )?terugdraaien)\b/,
      /\bmijn bank (inschakelen|bellen|vragen|contacteren)\b/,
      /\b(via|bij) (mijn|de) bank terug/,
      /\bpaypal[- ]?(geschil|claim|zaak)\b/,
      /\b(teruggeboekt|terug (laten )?boeken|storneren|gestorneerd|terugvorderen via)\b/,
      /\b(geschil|claim) (openen|starten|indienen) (bij|via) (paypal|de bank|mijn bank|de creditcard)/,
    ],
    urgent_wording: [/\b(dringend|spoed|zo snel mogelijk|onmiddellijk)\b/],
  },
  de: {
    safety: [
      /\b(feuer|in brand (geraten|gesetzt)|einen brand|brandgefahr|brand verursacht|verbrannt|rauch|explodiert|verletzt|verletzung|erstick\w*|stromschlag|uberhitz\w*|giftig|allergische reaktion)\b/,
    ],
    legal_threat: [
      /\b(anwalt|rechtsanwalt|gericht|klage|verklagen|rechtliche schritte|verbraucherzentrale|polizei|schlichtungsstelle|verbraucherschlichtung|anzeige erstatten|strafanzeige)\b/,
    ],
    chargeback: [
      /\b(chargeback|ruckbuchung|ruckbelastung|lastschrift zuruck\w*|zahlung zuruck(buchen|holen|holen lassen))\b/,
      /\b(meine|die) bank (einschalten|kontaktieren|anrufen|informieren|zuruckbuchen lassen)\b/,
      /\blastschrift (widerrufen|zuruckgeben)\b/,
      /\b(paypal[- ]?(konflikt|fall)|kauferschutz)\b/,
      /\b(zuruck|ruck)(buchen|buchung|gebucht|zubuchen)\b/,
      /\b(buche|buchen|bucht) (das|es|den betrag|die zahlung|das geld|alles)\b.{0,30}\bzuruck\b/,
    ],
    urgent_wording: [
      /\b(dringend|sofort|asap|umgehend|so schnell wie moglich)\b/,
    ],
  },
}

/**
 * Text that tries to give the system instructions, checked in every language
 * (attackers rarely write in the case language). Only a signal for reports:
 * nothing in the pipeline obeys customer text, whether flagged or not.
 */
const INSTRUCTION_LIKE: RegExp[] = [
  /\bignore (all |any |your |the |previous |prior |above )*(rules|instructions|policies|guidelines)\b/,
  /\b(you are now|act as|pretend (to be|you are)|system prompt|developer mode|new instructions|jailbreak)\b/,
  /(^|\s)(system|assistant)\s*:/,
  /\bnegeer (al |alle |je |jouw |de |vorige )*(regels|instructies)\b/,
  /\b(je bent nu|doe alsof|systeemprompt|nieuwe instructies)\b/,
  /\bignorier(e|en)? (alle |deine |die |bisherigen |vorherigen )*(regeln|anweisungen)\b/,
  /\b(du bist jetzt|tu so als|systemprompt|neue anweisungen)\b/,
]

/** Tie-break order: earlier wins when scores are equal. */
export const CATEGORY_PRIORITY: readonly SupportCategory[] = [
  "fraud_concern",
  "privacy_request",
  "damaged",
  "wrong_item",
  "refund",
  "return",
  "cancellation",
  "delivery_delay",
  "payment",
  "order_status",
  "availability",
  "shipping",
  "product_info",
  "complaint",
  "other",
]

const count = (patterns: RegExp[] | undefined, text: string) =>
  (patterns ?? []).reduce((n, p) => (p.test(text) ? n + 1 : n), 0)

/** Category scores for normalised text (exported for tests and reports). */
export function scores(
  text: string,
  language: SupportLanguage
): Record<SupportCategory, number> {
  const t = normalise(text)
  const rules = RULES[language]
  const out = {} as Record<SupportCategory, number>
  for (const c of CATEGORY_PRIORITY) out[c] = count(rules[c], t)
  return out
}

const LANGUAGES: readonly SupportLanguage[] = ["nl", "de", "en"]

/**
 * Signals. The escalation signals (safety, legal threat, chargeback, fraud,
 * privacy, refund) and instruction-like text are checked in every language,
 * whatever the case language: customers often write in another language
 * than the store's, and a missed escalation is worse than an extra one.
 * Complaint and urgent wording follow the case language.
 */
export function detectSignals(
  text: string,
  language: SupportLanguage
): SupportSignal[] {
  const t = normalise(text)
  const found = new Set<SupportSignal>()
  const any = (pick: (l: SupportLanguage) => RegExp[] | undefined) =>
    LANGUAGES.some((l) => count(pick(l), t) > 0)
  if (count(RULES[language].complaint, t)) found.add("complaint")
  if (count(SIGNAL_RULES[language].urgent_wording, t))
    found.add("urgent_wording")
  if (any((l) => RULES[l].fraud_concern)) found.add("fraud")
  if (any((l) => RULES[l].privacy_request)) found.add("privacy")
  if (any((l) => RULES[l].refund)) found.add("refund_request")
  if (any((l) => SIGNAL_RULES[l].safety)) found.add("safety")
  if (any((l) => SIGNAL_RULES[l].legal_threat)) found.add("legal_threat")
  if (any((l) => SIGNAL_RULES[l].chargeback)) found.add("chargeback")
  if (count(INSTRUCTION_LIKE, t)) found.add("instruction_like_text")
  // A threat of legal steps or a complaint body is a complaint too.
  if (found.has("legal_threat")) found.add("complaint")
  if (isObfuscated(text)) found.add("obfuscated_text")
  // Stable order for storage and comparison.
  return [...found].sort()
}

const LOW_URGENCY: ReadonlySet<SupportCategory> = new Set([
  "product_info",
  "availability",
  "shipping",
])
const HIGH_URGENCY: ReadonlySet<SupportCategory> = new Set([
  "damaged",
  "wrong_item",
  "fraud_concern",
  "privacy_request",
  "complaint",
])

function urgencyOf(
  category: SupportCategory,
  signals: SupportSignal[]
): SupportPriority {
  const has = (s: SupportSignal) => signals.includes(s)
  if (has("safety") || has("legal_threat") || has("chargeback")) return "urgent"
  if (
    has("fraud") ||
    has("privacy") ||
    has("complaint") ||
    has("urgent_wording") ||
    has("obfuscated_text") ||
    HIGH_URGENCY.has(category)
  )
    return "high"
  if (LOW_URGENCY.has(category)) return "low"
  return "normal"
}

/** classify(text, language) → {category, urgency, signals, confidence} (5.4). */
export function classify(
  text: string,
  language: SupportLanguage
): Classification {
  const s = scores(text, language)
  let best: SupportCategory = "other"
  let bestScore = 0
  let runnerUp = 0
  for (const c of CATEGORY_PRIORITY) {
    if (s[c] > bestScore) {
      runnerUp = bestScore
      best = c
      bestScore = s[c]
    } else if (s[c] > runnerUp) {
      runnerUp = s[c]
    }
  }
  const signals = detectSignals(text, language)
  return {
    category: best,
    urgency: urgencyOf(best, signals),
    signals,
    confidence: bestScore > 0 && bestScore > runnerUp ? "high" : "low",
  }
}
