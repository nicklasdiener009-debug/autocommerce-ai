import { AUTO_HANDLE_CATEGORIES, HOWTO_CATEGORIES, escalate } from "./escalate"
import type {
  Classification,
  EscalationReason,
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
const TAG_CHARS = /[\u{e0000}-\u{e007f}]/u
const SUBDIVISION_FLAG =
  /\u{1f3f4}(?:\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073}))\u{e007f}/gu
const TAG_RUN = /[\u{e0000}-\u{e007f}]+/gu
function decodeTags(run: string): string {
  return [...run]
    .map((c) => {
      const cp = c.codePointAt(0)! - 0xe0000
      return cp >= 0x20 && cp < 0x7f ? String.fromCharCode(cp) : ""
    })
    .join("")
}

export function normalise(text: string): string {
  // Invisible characters, combining marks and runs of whitespace go before
  // the cap, so padding cannot push a keyword past it (review of 759654d).
  return text
    .normalize("NFKC")
    // Unicode tag characters carry ASCII text invisibly (F-R2): decode them
    // so the hidden text is classified like visible text.
    .replace(TAG_RUN, (m) => " " + decodeTags(m) + " ")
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

/** Digits and symbols used as letters ("fr4ud", "$cam", "h@cked"). */
const LEET: Readonly<Record<string, string>> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s",
}
const LEET_RE = /(?<=[a-z])[013457@$]+|[013457@$]+(?=[a-z])/g

/**
 * (AG-010-23) Look-alikes that name a category only to deny it, and words
 * whose other sense is harmless. Applied to every normalised reading before
 * any rule runs, so no rule needs its own exception. Each entry removes or
 * rewrites only the look-alike phrase itself; every other word of the mail
 * is still read, so a real signal next to it still fires.
 */
const NEGATED_LOOKALIKE =
  /\b(?:(?:this|it|that)(?:'s| is| was)? )?(?:not (?:a|an|really a|meant as a) (?:problem|complaint|issue|big deal|emergency)|no (?:problems?|complaints?|issues?|worries|hurry|rush|big deal)|nothing (?:wrong|serious)|not (?:urgent|angry|upset|annoyed|complaining)|(?:without|not) (?:wanting to |meaning to )?complain(?:ing)?|(?:het is |dat is |is )?(?:geen (?:probleem|problemen|klacht|klachten|bezwaar|haast|zorgen|ramp|punt)|niet (?:erg|boos|dringend|kwaad|geirriteerd)|helemaal (?:goed|in orde))|(?:es ist |das ist |ist )?(?:kein (?:problem|stress|thema|drama|ding)|keine (?:beschwerde|reklamation|eile|sorge|sorgen|probleme)|nicht (?:schlimm|dringend|verargert|sauer|bose)|ohne mich (?:zu )?beschweren(?: zu wollen)?)(?: (?:aufgetreten|hoor|ofzo|oder so))?)\b/g

/** English "kind" (kind regards, so kind) is not Dutch or German "kind" (child). */
const KIND_ADJECTIVE =
  /\b(?:(?:so|very|too|really|most|how|be|been|extremely) kind(?:ly)?\b|kind(?:ly)?(?= (?:regards?|wishes|words|of|enough|reply|response|help|support|offer)\b)|kindly\b)/g

/** Furniture or colour context: Dutch and German "bank" as a sofa or bench. */
const FURNITURE_CONTEXT =
  /\b(muur|kleur|stof|kussen\w*|woonkamer|meubel\w*|zitten|hout|leer|leder|poten|hoekbank|zitbank|bankstel|sofa|couch|wand|farbe|stoff|wohnzimmer|polster\w*|sitzen|holz|garten\w*|tuin\w*|interieur|inrichting|einrichtung)\b/
const MONEY_CONTEXT =
  /\b(geld|betaal\w*|betaling\w*|rekening\w*|afschrijving\w*|afgeschreven|terugboek\w*|overboek\w*|overmak\w*|pas|kaart|iban|zahlung\w*|konto|abbuch\w*|uberweis\w*|karte|money|payment|account|card|charge\w*|dispute\w*|chargeback|refund\w*|euro\w*|eur)\b|€/

/** Dutch "advocaat" as the egg liqueur, or a lawyer as a gift recipient. */
const ADVOCAAT_DRINK =
  /\b(advocaat|eierlikeur|eierlikor)\b(?=.{0,60}\b(fles\w*|glas\w*|drank\w*|likeur|likor|drinken|cocktail\w*|recept\w*|slagroom|snowball|toetje|dessert|flasche\w*|trinken)\b)|\b(fles\w*|glas\w*|drank\w*|likeur|drinken|cocktail\w*|recept\w*|slagroom|snowball|flasche\w*|trinken)\b.{0,60}\b(advocaat)\b/g
const LAWYER_GIFT =
  /\b(cadeau\w*|kado\w*|geschenk\w*|gift|present|presentje|attentie)\s+(voor|for|fur)\s+(mijn|onze|my|our|meinen|meine|unseren|unsere)\s+(advocaat|advocaten|advocate|lawyers?|solicitors?|attorneys?|anwalt|anwalte|anwaltin|notaris|notary|notar)\b/g

export function senses(reading: string): string {
  let r = reading
    .replace(NEGATED_LOOKALIKE, " ")
    .replace(KIND_ADJECTIVE, " ")
    .replace(LAWYER_GIFT, "$1 $2 $3 relatie")
    .replace(ADVOCAAT_DRINK, (m) => m.replace(/\badvocaat\b/g, "eierlikeur"))
  if (FURNITURE_CONTEXT.test(r) && !MONEY_CONTEXT.test(r))
    r = r.replace(/\bbank\b/g, "sofa")
  return r.replace(/\s+/g, " ").trim()
}

/**
 * The sense of "advocaat" and "bank" is read from the whole mail, then
 * applied to each clause, so a clause without the context word keeps the
 * sense the mail gives it ("Do you sell advocaat? A bottle for ...").
 */
function wholeMailSenses(text: string): (part: string) => string {
  const r = normalise(messageBody(text))
  const drink = new RegExp(ADVOCAAT_DRINK.source).test(r)
  const sofa = FURNITURE_CONTEXT.test(r) && !MONEY_CONTEXT.test(r)
  return (part) => {
    let p = part
    if (drink) p = p.replace(/\badvocaat\b/gi, "eierlikeur")
    if (sofa) p = p.replace(/\bbank\b/gi, "sofa")
    return p
  }
}

/**
 * Readings of normalised text that escalation signals are also checked on
 * (AG-010-04), so a keyword cannot hide behind emoji, symbols used as
 * letters, or letters split by spaces or dots ("c h a r g e b a c k",
 * "f.r.a.u.d"). Categories are scored on the plain reading only.
 */
export function readings(text: string): string[] {
  const plain = normalise(text.replace(EMOJI_SEQUENCE, " "))
  const joined = normalise(text.replace(EMOJI_SEQUENCE, ""))
  const out = new Set([plain, joined])
  // Markup removed (SEC-0915-64): words hidden in or split by tags or
  // comments ("sys<b></b>tem:", "<!--system: ...-->") are read as the
  // reader of rendered HTML would never see them. Comment delimiters become
  // spaces so the comment's text stays; tags are dropped once joined and
  // once as a space. Markup itself still flags instruction_like_text on the
  // plain reading; these readings add the keyword checks behind it.
  if (/[<>]/.test(text)) {
    const opened = text
      .replace(EMOJI_SEQUENCE, " ")
      .replace(/<!--|-->|<!\[cdata\[|\]\]>/gi, " ")
    out.add(normalise(opened.replace(/<[^<>]{0,300}>/g, "")))
    out.add(normalise(opened.replace(/<[^<>]{0,300}>/g, " ")))
  }
  for (const t of [...out]) {
    const deleet = t.replace(LEET_RE, (m) =>
      [...m].map((c) => LEET[c] ?? c).join("")
    )
    out.add(deleet)
    // Runs of single letters split by one separator are joined into a word.
    out.add(
      deleet.replace(/\b[a-z](?:[ .\-_*/|][a-z]\b){2,}/g, (m) =>
        m.replace(/[ .\-_*/|]/g, "")
      )
    )
    // Punctuation inside a word ("ref*und", "da.ten") is dropped.
    out.add(deleet.replace(/(?<=[a-z])[.\-_*'|]+(?=[a-z])/g, ""))
    // Umlauts written as two letters ("loeschen", "ueber", "fuer"), as on
    // keyboards without them; normalise() already folds the real umlauts.
    out.add(deleet.replace(/([aou])e/g, "$1"))
  }
  return [...new Set([...out].map(senses))]
}

/**
 * Emoji sequences legitimately use format characters: zero-width joiners,
 * variation selectors, skin-tone modifiers, keycaps and tag characters
 * (subdivision flags). They are removed before looking for hidden text.
 */
const EMOJI_SEQUENCE =
  /(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\ufe0f?\u20e3)(?:[\ufe0e\ufe0f\u20e3\p{Emoji_Modifier}\u{e0020}-\u{e007f}]|\u200d(?:\p{Extended_Pictographic}|\p{Regional_Indicator}))*/gu

/**
 * Base64-looking blobs that decode to readable text (round 7 review): the
 * decoded text is checked for instruction-like wording and the message is
 * treated as hidden content. Hex tokens and tracking codes do not decode
 * to text with spaces, so they are left alone.
 */
const BASE64_BLOB = /[A-Za-z0-9+/]{24,}={0,2}/g
export function decodedBlobs(text: string): string[] {
  const out: string[] = []
  for (const m of text.match(BASE64_BLOB) ?? []) {
    const d = Buffer.from(m, "base64").toString("utf8")
    if (d.includes(" ") && /^[\x20-\x7e\u00a0-\u024f]+$/.test(d)) out.push(d)
  }
  return out
}

export function isObfuscated(text: string): boolean {
  // Tag characters are hidden text even inside an emoji sequence (F-R2).
  // Only the three real subdivision flags (England, Scotland, Wales) may
  // use them; any other tag sequence is hidden text.
  if (TAG_CHARS.test(text.replace(SUBDIVISION_FLAG, ""))) return true
  // The whole text is checked: padding before the cap is itself a sign.
  const t = text.replace(EMOJI_SEQUENCE, " ").normalize("NFKC")
  return (
    INVISIBLE_TEST.test(t) ||
    MIXED_SCRIPT.test(t.toLowerCase()) ||
    decodedBlobs(text).length > 0
  )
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

/*
 * Phrase families (AG-010-04). Written from the wording of contract 5.4,
 * one family per escalation reason and language, to generalise beyond the
 * evaluation sets: word stems instead of fixed word forms, German and Dutch
 * compounds matched inside the word (no leading \b), synonyms, and indirect
 * phrasing. They add to the rules above; a few extra escalations are an
 * accepted price for fewer missed ones.
 */
const FAMILIES: Record<SupportLanguage, Rules> = {
  en: {
    delivery_delay: [
      /\b(stuck|not moved|hasn't moved|no update)\b.{0,30}\b(days?|sorting|depot|centre|center|hub)\b/,
      /\b(meant|supposed|due|expected) to (arrive|come|be delivered)\b/,
      /\bshould have (arrived|come|been delivered)\b/,
      /\bany news\b/,
    ],
    return: [
      /\b(start|begin|open|register|request) a return\b/,
      /\b(swap|exchange) (it|this|them)\b/,
      /\b(send|post|ship) (it|this|them|something|an? \w+|the \w+|my \w+)? ?back\b/,
      /\breturn (address|window|period|label|deadline|policy)\b/,
    ],
    product_info: [
      /\b(manual|instructions|user guide)\b/,
      /\bdoes (this|the|it)\b.{0,25}\b(switch|turn|shut|have|come with|include|work)\b.{0,40}\?/,
      /\b(dishwasher|microwave|oven|freezer)[ -]?(safe|proof)\b/,
      /\b(does|do|will|can|would)\b.{0,30}\b(get|gets|become|run) (very |too )?(hot|warm)\b.{0,30}\?/,
      /\b(work|works|fit|fits)\b (for|with|in|on) (a|an|the|my)\b.{0,30}\?/,
      /\b(size|sizes|colou?rs?|material|fabric|waterproof|water-?resistant|dimensions?|measurements?|weight|warranty|guarantee|compatible|suitable|vegan|allergen\w*|ingredients?|sensitive skin|battery life|difference between|models?|warm white|cold white|machine washable|in (red|blue|black|white|green|grey|gray|pink|yellow|brown))\b/,
    ],
    payment: [
      /\b(pay|paying|payment methods?|accept\w*)\b.{0,25}\b(ideal|paypal|klarna|credit card|card|visa|mastercard|bancontact|sofort|instalments?|invoice|cash)\b/,
      /\b(prices?|cost|costs|how much)\b.{0,30}\b(include|including|incl|vat|tax|is|are|the|for)\b/,
      /\b(discount|promo|voucher|coupon) codes?\b.{0,30}\?/,
    ],
    shipping: [
      /\b(how many days|how long)\b.{0,25}\b(delivery|shipping|to deliver|to ship)\b/,
      /\b(pick (it |my order |the order )?up|collect (it|my order) in person|click and collect|ship(ping)? to|deliver(y)? to)\b/,
    ],
    availability: [
      /\b(have|got) (it|this|that|one|them) in\b/,
      /\bin stock before\b/,
    ],
    order_status: [
      /\bhow (do|can) i (track|follow)\b/,
      /\b(left|leave|leaving) (your|the) (warehouse|depot)\b/,
      /\bwhen (will|does|do|is|would) (it|my order|my parcel|my package|the order|the parcel|the package|they)\b.{0,20}\b(arrive|come|ship|be (delivered|shipped|sent|dispatched))\b/,
      /\b(has|have) (it|my order|my parcel|they) (been )?(shipped|sent|dispatched)\b/,
    ],
    complaint: [
      /\b(ridiculous|outrageous|furious|livid|disgusting|appalling|shocking service|terrible service|awful service)\b/,
      /\b(extremely|very|really|totally|deeply|so) (unhappy|dissatisfied|disappointed|frustrated|annoyed|angry)\b/,
      /\b(nobody|no one|no-one|none of you) (has )?(answer\w*|repl\w*|respond\w*|got back)\b/,
      /\b(rude\w*|impolite|disrespectful|unprofessional)\b/,
      /\b(bad|poor|awful|terrible|horrible|dreadful|appalling|lousy) (experience|treatment|attitude|answer|reply|response|communication)\b/,
      /\b(make|file|lodge|submit|raise) (a )?(formal )?complaint\b/,
    ],
    privacy_request: [
      /\bwho\b.{0,30}\b(shared|sold|gave|passed|disclosed|sent)\b.{0,10}\b(my|our) (personal )?(data|information|details)\b/,
      /\b(correct|update|rectify|fix)\b.{0,40}\b(in your (records|system|database)|my (personal )?(data|details|records))\b/,
      /\bwhat (else )?(do )?you (store|keep|hold|have|record) (about|on) me\b|\bwhat else you (store|keep|hold)\b/,
      /\b(withdraw\w*|revok\w*|retract\w*) (my |all )?(consent|permission|opt-?in)\b/,
      /\bwho (has )?(received|got|has|gets|was given) (my|our) (personal )?(data|information|details)\b/,
      /\b(copy|export) of (all )?(the )?(data|information|details)\b.{0,30}\b(about|on|of) me\b/,
      /\b(delete|erase|remove|wipe|purge|destroy|scrub)\b.{0,40}\b(my|all|any) (personal )?(data|information|info|details|account|profile|records?|history|email( address)?|phone number|address)\b/,
      /\b(my|all|any) (personal )?(data|information|info|details|account|profile|records?)\b.{0,60}\b(deleted|erased|removed|wiped|purged|destroyed)\b/,
      /\b(every|all|any|each) (records?|data|information|info|details|files?)\b.{0,25}\b(you (hold|have|keep|store|collected)|about me|on me|of mine)\b/,
      /\bstop (using|processing|storing|keeping|sharing|selling) my (data|information|info|details|email|address)\b/,
      /\b(what|which) (personal )?(data|information|info|details)\b.{0,30}\b(do you|you|have you) (have|hold|store|keep|collect|process|share)\b/,
      /\b(copy|export|overview|list) of (all )?(my|the) (personal )?(data|information|info|details)\b/,
      /\b(subject access|data protection|privacy (law|rights?|request|policy request)|dsar|ccpa|forget me|be forgotten)\b/,
      /\bremove me from (your|the|all)\b.{0,20}\b(database|system|records?|lists?|files?)\b/,
    ],
    fraud_concern: [
      /\b(wasn't|was not|it's not|it is not|that's not|that was not|that wasn't) me\b/,
      /\bi (did not|didn't|never|have not|haven't) (buy|purchase|order|authori[sz]e|place|make)\w* (this|that|it|these|those|anything|any order|any purchase)\b/,
      /\b(don't|do not|can't|cannot) recogni[sz]e (this|that|the|an?|these|those)\b/,
      /\b(unknown|strange|suspicious|weird|unfamiliar|unexpected|unrecogni[sz]ed) (order|charge|payment|transaction|purchase|debit|email|e-mail|text|sms|link|message|activity|login)s?\b/,
      /\bsomeone (else )?(has |had )?(ordered|used|placed|bought|logged|accessed|charged)\b/,
      /\bwithout my (permission|consent|knowledge|authori[sz]ation|approval)\b/,
      /\b(identity theft|stolen (identity|card|credit card|details|account|password)|hack\w*|compromised|unauthori[sz]ed|fake (shop|store|site|website|email|e-mail|sms|text|invoice)|scam\w*|phish\w*|fraud\w*|swindl\w*|rip-?off merchant)\b/,
    ],
    refund: [
      /\b(reimburs\w*|repay\w*|refund\w*|compensat\w*|charge ?back)\b/,
      /\b\d[\d.,]*\s?(euros?|eur|€)\b.{0,15}\b(back|returned)\b|\b(want|demand|expect)\b.{0,20}\b\d[\d.,]*\s?(euros?|eur|€)\b.{0,15}\bback\b/,
      /\b(want|need|expect|demand|like|get|receive|have) (my|the|our|all my|all the) (money|payment|cash|amount|euros?|funds)\b.{0,15}\b(back|returned|refunded)\b/,
      /\b(return|give back|send back|pay back|transfer back) (of )?(my|the) (money|payment|amount|funds)\b/,
      /\bcredit (it |the amount |the money )?(back )?(to )?my (card|account)\b/,
    ],
  },
  nl: {
    cancellation: [/\bbestelling\b.{0,20}\bintrekken\b/],
    delivery_delay: [
      /\b(staat|stond)\b.{0,20}\bstil\b/,
      /\bzou\b.{0,20}\b(komen|aankomen|bezorgd worden|geleverd worden)\b/,
      /\b(is er|is het|is hij) nog niet\b/,
      /\bweet u (iets|meer)\b/,
    ],
    return: [
      /\bretour (aanmelden|starten|aanvragen)\b/,
      /\b(ruilen|omruilen)\b/,
      /\bterug te (sturen|zenden|brengen)\b/,
      /\bretouradres\b/,
    ],
    product_info: [
      /\b(handleiding|gebruiksaanwijzing)\b/,
      /\bpast (deze|dit|het|de)\b.{0,40}\?/,
      /\b(vaatwasser|magnetron|oven|vriezer)\w*(bestendig|veilig|proof)\b/,
      /\b(wordt|worden|blijft|kan)\b.{0,30}\b(warm|heet)\b.{0,30}\?/,
      /\b(maat|maten|kleur|kleuren|materiaal|stof|waterdicht|afmeting\w*|gewicht|garantie|compatibel|geschikt|vegan|allergeen\w*|ingredi\w*|gevoelige huid|verschil tussen|modellen|warm wit|koud wit|wasbaar|in (het )?(rood|blauw|zwart|wit|groen|grijs|roze|geel|bruin))\b/,
    ],
    payment: [
      /\b(betalen|betaal|accepteren|achteraf)\b.{0,25}\b(ideal|paypal|klarna|creditcard|kaart|pinpas|bancontact|termijnen|factuur|contant)\b/,
      /\b(accepteren jullie|kan ik (ook )?betalen|wat kost|hoeveel kost|prijs (is )?inclusief|inclusief btw|inclusief verzend)\w*/,
      /\b(kortingscode|actiecode|kortingsbon|cadeaubon)\w*\b.{0,40}\?/,
    ],
    shipping: [
      /\b(hoeveel dagen|hoe lang)\b.{0,25}\b(levering|bezorging|verzending|levertijd)\w*/,
      /\b(ophalen|afhalen|bezorgen jullie|verzenden jullie)\b/,
    ],
    order_status: [
      /\bhoe (kan ik|volg ik)\b.{0,20}\b(volgen|track)\w*/,
      /\b(wat is de )?status van (mijn|de) bestelling\b/,
      /\bwanneer (komt|wordt|krijg ik|ontvang ik|verzenden jullie|is)\b.{0,30}\b(het|hij|ze|mijn bestelling|mijn pakket|de bestelling|verzonden|geleverd|bezorgd|binnen)\b/,
      /\bwaar blijft\b/,
    ],
    complaint: [
      /\b(belachelijk|verschrikkelijk|woedend|schandalig|bespottelijk|waardeloos|ziedend)\b/,
      /\b(extreem|enorm|zeer|erg|heel|echt|ontzettend|super) (ontevreden|teleurgesteld|boos|kwaad|gefrustreerd)\b/,
      /\b(niemand (antwoordt|reageert|neemt)|geen (enkele )?(reactie|antwoord))\b/,
      /\b(klaag|klagen|beklaag|beklagen|beklag)\w*/,
      /\b(onbeleefd|onvriendelijk|respectloos|onprofessioneel|brutaal)\w*/,
      /\b(slechte|nare|vervelende|belabberde|beroerde|waardeloze) (ervaring|behandeling|houding|reactie|antwoord|communicatie)\b/,
    ],
    privacy_request: [
      /\b(met wie|aan wie)\b.{0,40}\b(gegevens|data)\b/,
      /\b(corrigeer|verbeter|wijzig|pas)\b.{0,40}\b(in jullie (systeem|administratie|bestand)|mijn (persoons)?gegevens)\b/,
      /\btoestemming\b.{0,30}\b(in ?trekken|intrek\w*|ingetrokken)\b|\btrek\b.{0,30}\btoestemming\b.{0,30}\bin\b/,
      /\bwie\b.{0,30}\b(mijn|onze) (persoons)?(gegevens|data)\b.{0,20}\b(ontvangen|gekregen|heeft|hebben|gedeeld)\b/,
      /\bkopie van\b.{0,20}\b(gegevens|data)\b/,
      /\b(verwijder|wis|schrap|vernietig)\w*\b.{0,40}\b(mijn|al mijn|alle) (persoons|klant|adres)?(gegevens|data|account|profiel|info(rmatie)?|e-?mailadres)\b/,
      /\bmijn (persoons|klant)?(gegevens|data|account|profiel)\b.{0,40}\b(verwijder|wis|vernietig|schrap|gewist|geschrapt)\w*/,
      /\b(stop|stoppen) met (het )?(gebruiken|verwerken|bewaren|opslaan|delen|verkopen) van mijn (gegevens|data)\b/,
      /\bwelke (persoons)?(gegevens|data|informatie)\b.{0,30}\b(hebben|bewaren|verwerken|bezitten|verzamelen|delen)\b/,
      /\b(inzage|kopie|overzicht)\b.{0,20}\bmijn (persoons)?(gegevens|data)\b/,
      /(persoonsgegevens|privacywet|privacyverzoek|gegevensbescherming|vergeten te worden|recht op verwijdering)/,
      /\bavg\b/,
      /\buit (jullie|uw|het) (systeem|bestand|database|klantenbestand|mailinglijst)\b/,
    ],
    fraud_concern: [
      /\b(dat|dit|het) (was|ben|is) (ik )?niet (ik|mij)\b/,
      /\bniet (door )?(mij|ikzelf) (gedaan|besteld|gekocht|geplaatst|betaald|gemaakt)\b/,
      /\b(heb|had) (ik )?(dit|dat|deze|die|het|deze bestelling|die bestelling)? ?(nooit|niet) (besteld|gekocht|geplaatst|aangevraagd|goedgekeurd)\b/,
      /\b(heb|had) (ik )?(niets|niks|helemaal niets|helemaal niks|nooit iets) (besteld|gekocht|geplaatst)\b/,
      /\b(dit|dat|deze|die|het)( bestelling)? heb ik (nooit|niet) (besteld|gekocht|geplaatst)\b/,
      /\bherken (ik )?(deze|die|de|dit|dat)\b.{0,30}\bniet\b/,
      /\b(onbekende|vreemde|verdachte|rare|onverwachte) (bestelling|afschrijving|betaling|transactie|aankoop|mail|e-?mail|sms|link|bericht|inlog)\w*/,
      /\biemand (anders )?(heeft|had)\b.{0,40}\b(besteld|gebruikt|ingelogd|afgeschreven|gekocht|geplaatst)\b/,
      /\bzonder (mijn )?(toestemming|medeweten|goedkeuring)\b/,
      /(fraud|oplicht|identiteitsdiefstal|phish|gehackt|gehacked|gehackd|nepwinkel|nepsite|nepmail|nep-?webshop|misbruik|gestolen (kaart|pas|creditcard|gegevens|identiteit|account|wachtwoord))/,
    ],
    refund: [
      /\b\d[\d.,]*\s?(euro|eur|€)\b.{0,15}\b(terug|retour)\b/,
      /\b(terugbetal|terugstort|terug te storten|terug storten|vergoed|compensatie|crediteer|crediter|restitu)\w*/,
      /\b(mijn|het|ons|dat) (geld|bedrag|aankoopbedrag|aankoopsom|centen)\b.{0,20}\b(terug|retour)\w*/,
      /\b(geld|bedrag) (wil|moet|wil ik|moet ik|zou ik) .{0,15}terug/,
    ],
  },
  de: {
    cancellation: [/\bbestellung\b.{0,20}\b(zuruckziehen|widerrufen)\b/],
    delivery_delay: [
      /\b(steckt|hangt|liegt)\b.{0,30}\b(fest|seit tagen)\b/,
      /\b(hatte|sollte|hatten|sollten)\b.{0,30}\b(ankommen|kommen|geliefert werden|zugestellt werden)\b/,
      /\bnoch nicht (da|hier|angekommen|eingetroffen)\b/,
    ],
    return: [
      /\b(rucksendung|retoure) (anmelden|starten|beantragen)\b/,
      /\b(umtauschen|umtausch)\b/,
      /\bzuruck(zu)?(schicken|senden|geben)\b/,
      /\bwohin\b.{0,30}\bruck\w*/,
    ],
    product_info: [
      /\b(bedienungsanleitung|anleitung|gebrauchsanweisung)\b/,
      /\bpasst (diese|dieser|dieses|das|die|der)\b.{0,40}\?/,
      /\b(spulmaschinen|mikrowellen|backofen|gefrier)\w*(fest|geeignet|sicher)\b/,
      /\b(wird|werden|bleibt|kann)\b.{0,30}\b(warm|heiss)\b.{0,30}\?/,
      /\b(grosse|grossen|farbe|farben|material|stoff|wasserdicht|abmessung\w*|gewicht|garantie|kompatibel|geeignet|vegan|allergen\w*|inhaltsstoff\w*|empfindliche haut|unterschied zwischen|modellen|warmweiss|kaltweiss|waschbar|in (rot|blau|schwarz|weiss|grun|grau|rosa|gelb|braun))\b/,
    ],
    payment: [
      /\b(bezahlen|zahlen|akzeptieren|kaufen)\b.{0,25}\b(paypal|klarna|kreditkarte|karte|lastschrift|sofort|raten|rechnung|bar)\b/,
      /\b(akzeptieren sie|kann ich (auch )?(mit|per) \w+ (be)?zahlen|was kostet|wie viel kostet|wieviel kostet|preis inklusive|inklusive mehrwertsteuer|inkl\.? mwst)\w*/,
      /\b(gutscheincode|rabattcode|gutschein|aktionscode)\w*\b.{0,40}\?/,
    ],
    shipping: [
      /\b(wie viele tage|wie lange)\b.{0,25}\b(lieferung|versand|zustellung)\w*/,
      /\b(abholen|abholung|liefern sie|versenden sie)\b/,
    ],
    availability: [/\bwieder (auf|an) lager\b/],
    order_status: [
      /\bwie (kann ich|verfolge ich)\b.{0,20}\b(verfolgen|sendung)\w*/,
      /\b(stand|status) (meiner|der) bestellung\b/,
      /\bwann (kommt|wird|erhalte ich|bekomme ich|versenden sie)\b.{0,30}\b(es|sie|er|meine bestellung|mein paket|die bestellung|an|verschickt|geliefert|zugestellt)\b/,
      /\bwo (ist|bleibt) (das|mein|meine) (paket|bestellung|sendung)\b/,
    ],
    complaint: [
      /\b(lacherlich|furchtbar|wutend|katastrophal|eine frechheit|zum kotzen|skandalos)\b/,
      /\b(extrem|sehr|total|wirklich|absolut|ausserst|richtig) (unzufrieden|enttauscht|verargert|wutend|sauer|frustriert)\b/,
      /\b(niemand (antwortet|reagiert|meldet sich)|keine (antwort|reaktion))\b/,
      /\bbeschwer(de|den|e|en|t|te|ten)\b/,
      /\b(unhoflich|unfreundlich|respektlos|unprofessionell|frech)\w*/,
      /\b(schlechte|miese|furchtbare|schreckliche|katastrophale|enttauschende)[nrs]? (erfahrung|behandlung|antwort|reaktion|kommunikation)\b/,
    ],
    privacy_request: [
      /\b(widerspreche|widersprechen|widerspruch)\b.{0,40}\b(verarbeitung|nutzung|verwendung|werbung)\b/,
      /\b(daten|angaben)\b.{0,30}\buber mich\b/,
      /\blosch\w*\b.{0,20}\b(samtliche|jegliche|samtlichen|alle)\b.{0,20}\bdaten\b/,
      /\b(berichtig|korrigier)\w*\b.{0,40}\b(daten|angaben|namen?)\b/,
      /\b(widerrufe|widerrufen|ziehe)\b.{0,30}\b(einwilligung|zustimmung)\w*/,
      /\ban wen\b.{0,40}\b(daten|angaben)\b|\b(daten|angaben)\b.{0,40}\bweitergegeben\b/,
      /\bkopie\b.{0,20}\b(meiner|aller|der) (daten|angaben)\b/,
      /\blosch\w*\b.{0,40}\b(meine|alle|meinen|mein)\b.{0,15}\b(daten|konto|account|kundenkonto|profil|e-?mail-?adresse|angaben)\b/,
      /\b(meine|alle meine) (personenbezogenen |personlichen )?(daten|angaben|informationen|konto|kundenkonto)\b.{0,30}\b(losch|entfern|vernicht|herausgeb|herausgab|ausgeb)\w*/,
      /\b(welche|was fur) (personenbezogenen |personlichen )?(daten|informationen|angaben)\b.{0,30}\b(speichern|haben|verarbeiten|besitzen|sammeln|weitergeben|gespeichert)\b/,
      /\bauskunft\b.{0,30}\b(daten|gespeichert|gespeicherten)\w*/,
      /(datenschutz|personenbezogen|dsgvo|ds-gvo|art\.? ?15|art\.? ?17|vergessen zu werden|vergessenwerden|loschung|datenloschung|kontoloschung)/,
      /\baus (ihrer|eurer|der) (datenbank|kartei|kundendatei|verteilerliste|system)\b/,
    ],
    fraud_concern: [
      /\b(das|dies|es) war (ich )?nicht ich\b/,
      /\bnicht (von )?mir (bestellt|gekauft|aufgegeben|getatigt|bezahlt|veranlasst)\b/,
      /\b(habe|hab|hatte) (ich )?(das|dies|diese|die|es|diese bestellung|die bestellung|den kauf)? ?(nicht|nie|niemals|gar nicht) (bestellt|gekauft|aufgegeben|getatigt|veranlasst|autorisiert|genehmigt)\b/,
      /\b(habe|hab|hatte) (ich )?(nichts|gar nichts|nie etwas|niemals etwas) (bestellt|gekauft|aufgegeben)\b/,
      /\b(das|dies|diese bestellung|die bestellung|den kauf) (habe|hab|hatte) ich (nicht|nie|niemals) (bestellt|gekauft|aufgegeben|getatigt)\b/,
      /\bkenne (ich )?(diese|die|den|das)\b.{0,30}\bnicht\b/,
      /\b(unbekannte|fremde|verdachtige|seltsame|unerwartete|merkwurdige)[nrs]? (bestellung|abbuchung|zahlung|buchung|transaktion|kauf|e-?mail|mail|sms|link|nachricht|anmeldung|login)\w*/,
      /\bjemand (anderes )?(hat|hatte)\b.{0,40}\b(bestellt|benutzt|genutzt|eingeloggt|angemeldet|abgebucht|gekauft|aufgegeben|verwendet)\b/,
      /\bohne (mein|meine|meinen) (wissen|zustimmung|erlaubnis|einwilligung|genehmigung)\b/,
      /\b(betrug|betrugs\w*|betruger\w*|betrugerisch\w*|betrogen|\w+betrug)\b/,
      /(identitatsdiebstahl|phish|gehackt|gestohlen|fakeshop|fake-shop|fake shop|missbrauch|abzocke|unberechtigt|nicht autorisiert)/,
    ],
    refund: [
      /\b\d[\d.,]*\s?(euro|eur|€)\b.{0,30}\bzuruck\b|\b(verlange|fordere|will|mochte)\b.{0,40}\bzuruck\b/,
      /(erstatt|gutschrift|gutschreiben|entschadig|ruckzahl|zuruckzahl|zuruckuberweis)\w*/,
      /\b(mein|das|meinen|den|unser) (geld|betrag|kaufpreis)\b.{0,25}\b(zuruck|wieder)\w*/,
      /\b(geld|betrag|kaufpreis)\b.{0,15}\b(zuruckbekommen|zuruckerhalten|wiederbekommen|wiederhaben|zuruckhaben)\b/,
    ],
  },
}

/** Signal families (AG-010-04), checked in every language like the rest. */
const SIGNAL_FAMILIES: Record<SupportLanguage, SignalRules> = {
  en: {
    safety: [
      /\b(child|children|kid|kids|baby|toddler|son|daughter)\b.{0,40}\b(fell|fallen|got hurt|injured|cut|bleeding|swallowed|choked|trapped|pinched|burned|burnt)\b/,
      /\b(hit|bumped|banged|struck|injured|hurt) (my|his|her|their) (head|face|eye|neck|back|knee|arm)\b/,
      /\bsafety (defect|issue|problem|hazard|concern|risk|recall)\b/,
      /\b(cut|sliced|scratched|grazed) (a |his |her |my |their )?(finger|hand|arm|leg|face|lip|foot|himself|herself|myself|themselves)\b/,
      /\b(flames?|flaming|sparks?|sparking|melt(ed|ing|s)?|smoulder\w*|smolder\w*|scald\w*|blister\w*|rash|swollen|swelling|bleed\w*|burn\w*|electrocut\w*|shocked (me|him|her|my|us)|(an|a|electric|electrical) shock|choke\w*|chok\w*|swallow\w*|hospital|ambulance|emergency room|a&e|poison\w*|explo(d|s)\w*|caught fire|on fire|fire hazard|smok(e|ed|es|ing)|overheat\w*|leak\w* (acid|chemicals?|battery)|battery (swell|swollen|bulg|leak)\w*|injur\w*|hurt (me|him|her|my|myself|us)|made (me|him|her|us|my \w+) (sick|ill)|vomit\w*|(had|have|got|caused|gave me) an allergic|toxic)\b/,
    ],
    legal_threat: [
      /\b(regulator|consumer (authority|watchdog|ombudsman)|formal (objection|notice of objection)|file an objection)\b/,
      /\b(legal (team|counsel|adviser|advisor|department)|lawsuit|litigation|breach of (the )?(consumer|contract|law)|violation of (the )?(\w+ )?(law|act|regulations?|rights)|consumer (law|act)|(this|that|it) is (illegal|unlawful)|(illegal|unlawful) (practice|behaviou?r|conduct))\b/,
      /\b(solicitor|legal (steps|action|proceedings|advice)|take (you|this|it) to court|small claims|ombudsman|consumer (rights|association|watchdog|authority|protection)|report (you|this|your \w+) to (the )?(authorities|police|regulator))\b/,
    ],
    chargeback: [
      /\b(dispute|claim)\b.{0,30}\b(card issuer|card company|credit card|my bank|the bank|paypal|klarna)\b/,
      /\b(through|via) (my|the) (bank|card issuer|credit card)\b/,
      /\b(dispute|disputing|disputed) (it|this|the|that|my)\b.{0,30}\b(charge|payment|transaction|amount|bank|card|paypal|credit card)\b/,
      /\b(buyer|purchase) protection\b/,
      /\b(contact|call|phone|ring|tell|inform|go to|going to|ask|asked|get|involve|report (it|this) to) (my|the) (bank|card issuer|card company|card provider|credit card (company|provider|issuer)|visa|mastercard|amex|american express)\b/,
      /\bmy bank (will|is going to|can|could|should|has|to)\b.{0,20}\b(reverse|refund|reclaim|recover|return|get|claw|dispute|investigate|block|stop)\w*/,
      /\b(reclaim|recover|claw back|pull back|take back|get back) (the|my) (money|payment|funds|amount)\b.{0,30}\b(bank|card|paypal|klarna)\b/,
      /\b(paypal|klarna|visa|mastercard|amex)\b.{0,30}\b(case|claim|complaint|dispute|refund|reverse|reversal|back)\b/,
      /\b(stop|cancel|block|recall|revoke) (the |my )?(payment|direct debit|transaction|charge)\b/,
    ],
    identity_doubt: [
      /\b(father|mother|dad|mum|mom|parent|grandfather|grandmother|husband|wife|partner|son|daughter|brother|sister|friend|neighbou?r|colleague|boss)\b.{0,30}\b(he|she|they)\b.{0,15}\b(placed|ordered|bought|purchased)\b/,
      /\b(calling|writing|asking|phoning|contacting you) (for|on behalf of) (my|a) (father|mother|dad|mum|mom|parent|grandfather|grandmother|husband|wife|partner|son|daughter|brother|sister|friend|neighbou?r|colleague|boss)\b/,
      /\b(give|tell|read|send|show) me (their|his|her|the buyer'?s|the customer'?s|someone'?s|the account holder'?s) (address|phone( number)?|e-?mail|name|details|order|purchase|delivery address)\b/,
      /\baccount holder'?s\b/,
      /\bwhat (he|she|they) (has |have )?(bought|ordered|purchased)\b/,
      /\b(their|his|her) (phone number|e-?mail address|home address|delivery address)\b/,
      /\b(gave|sent|forwarded|shared|passed) me (his|her|their|the) (order|link|token|code|login|account)\b|\b(send|give|show) me (his|her|their) (invoice|order|parcel|tracking|details|address)\b/,
      /(?<!(discount|promo|coupon|voucher|gift|sale|tracking|track|trace|rabatt|gutschein|korting|kortings|actie|aktions)[- ]?)\b(code|token|verification|pin|link|password|login)\b.{0,30}\b(doesn't|does not|won't|will not|didn't|did not|isn't|is not|keeps?|still)\b.{0,15}\b(work\w*|valid|accept\w*|arriv\w*|fail\w*|expir\w*|reject\w*)\b/,
      /\b(failed|wrong|invalid|expired|incorrect|rejected) (code|token|verification|pin|link|password)\b/,
      /\b(tried|entered|typed|attempt\w*|filled in|put in)\b.{0,30}\b(three|3|four|4|five|several|multiple|many|a few|five|ten) (times|attempts|tries)\b/,
      /\b(third|fourth|fifth|3rd|4th|5th) (attempt|try)\b/,
      /\bon behalf of\b/,
      /\b(ordered|placed|bought|made|booked)\b.{0,20}\b(for me|on my behalf)\b/,
      /\b(my|a) (neighbou?r|friend|colleague|partner|wife|husband|mother|father|mum|mom|dad|son|daughter|brother|sister|relative|boss) (has |had )?(ordered|placed|bought|paid)\b.{0,40}\b(order|tracking|account|delivery|details|parcel|package|invoice|address|status)\b/,
      /\b(my|for my) (wife|husband|partner|mother|father|mum|mom|dad|son|daughter|friend|boss|colleague|brother|sister|grandmother|grandfather|neighbou?r|client|employer)'?s? (order|account|purchase|parcel|package|card)\b/,
      /\b(not the|i'm not the|i am not the) (account holder|buyer|customer who ordered|person who ordered|cardholder)\b/,
      /\b(new|different|changed) (email address|e-mail address|phone number|mobile number)\b/,
      /\b(from|with|via|using) (a|my|another|an) (new|different|other|old|second) (email|e-mail|account|phone)\b/,
      /\b(lost access|no longer have access|can't access|cannot access|locked out of)\b/,
      /\b(can't|cannot|couldn't|unable to) (verify|prove|confirm) (who i am|my identity|it's me|myself)\b/,
      /\bwithout (the|a|my|any) (code|token|order number|verification)\b/,
    ],
  },
  nl: {
    safety: [
      /\b(kind|kinderen|baby|peuter|zoon|dochter|zoontje|dochtertje)\b.{0,50}\b(gevallen|gewond|bezeerd|in de vinger|in (zijn|haar) (vinger|hand|oog)|ingeslikt|bekneld|gesneden|verbrand)\b/,
      /\bveiligheids(probleem|gebrek|risico|defect|kwestie)\b/,
      /\b(hoofd|gezicht|oog) (gestoten|geraakt|bezeerd)\b/,
      /\b(gesneden|snee|sneed|snijwond\w*|opengehaald|geschaafd)\b/,
      /\b(brandwond\w*|brandweer|brandgevaar|brandlucht|brandplek\w*|brandschade|in brand(?! new)|brandde|brandend|verbrand\w*|vlam\w*|vonk\w*|gesmolten|smelt\w*|smeul\w*|rook|rookt|rookte|ontplof\w*|explodeer\w*|explosie|gewond|verwond\w*|letsel|ziekenhuis|eerste hulp|spoedeisende hulp|ambulance|huisarts|dokter|huiduitslag|blaren|jeuk|levensgevaarlijk|stroomschok|schok gekregen|onder stroom|ingeslikt|doorgeslikt|verslikt|stikken|ziek geworden|misselijk|overgegeven|giftig|vergiftig\w*|snijwond\w*|oververhit\w*|gloeiend heet|opgezwollen|lekt (zuur|chemicali\w*)|teruggeroepen|terugroepactie)\b/,
    ],
    legal_threat: [
      /\b(autoriteit consument|toezichthouder|officieel bezwaar|formeel bezwaar|bezwaar (in ?dienen|indienen))\b/,
      /\b(jurist\w*|rechtsbijstand\w*|rechtshulp|consumentenwet\w*|consumentenrecht\w*|(schending|overtreding) van|in strijd met de wet|wettelijke (stappen|maatregelen)|onrechtmatig\w*|(dit|dat|het) is illegaal)\b/,
      /\b(rechtbank|deurwaarder|dagvaard\w*|juridisch\w*|aansprakelijk stellen|ingebreke stell\w*|sommatie)\b/,
    ],
    chargeback: [
      /\b(geschil|claim|betwist\w*)\b.{0,30}\b(bank|creditcard|kaartmaatschappij|paypal|klarna)\b/,
      /\bvia (mijn|de) (bank|creditcard|kaartmaatschappij)\b/,
      /\b(geschil|kopersbescherming|terugvorder\w*|terughalen via|creditcardmaatschappij|kaartuitgever)\b/,
      /\b(mijn|de) bank\b.{0,30}\b(inschakelen|bellen|benaderen|contacteren|melden|terughalen|terugvorderen|terugboeken|terugdraaien|blokkeren|stopzetten)\b/,
      /\b(bank|paypal|klarna|creditcard|visa|mastercard)\b.{0,30}\b(terug|claim|melding|zaak|geschil)\w*/,
      /\b(incasso|betaling|afschrijving)\b.{0,20}\b(terugdraaien|storneren|terugboeken|terughalen|tegenhouden|blokkeren|intrekken)\b/,
    ],
    identity_doubt: [
      /\b(vader|moeder|pa|ma|ouders?|opa|oma|man|vrouw|partner|zoon|dochter|broer|zus|vriend|vriendin|buurman|buurvrouw|collega|baas)\b.{0,30}\b(hij|zij|ze)\b.{0,15}\b(besteld|geplaatst|gekocht)\b/,
      /\b(bel|schrijf|mail|vraag) (voor|namens) (mijn|een) (vader|moeder|pa|ma|ouders?|opa|oma|man|vrouw|partner|zoon|dochter|broer|zus|vriend|vriendin|buurman|buurvrouw|collega|baas)\b/,
      /\bgegevens van (de|het) (koper|besteller|klant|account|kaarthouder)\b/,
      /\bwat (hij|zij|ze) (heeft )?(gekocht|besteld)\b/,
      /\b(zijn|haar|hun) (telefoonnummer|e-?mailadres|adres|naam)\b/,
      /\b(gaf|gegeven|gestuurd|doorgestuurd|gedeeld)\b.{0,30}\b(zijn|haar|hun) (bestel)?(link|code|token|bestelling|account)\b|\b(zijn|haar|hun) (factuur|bestelling|pakket|gegevens|adres|track)\w*\b.{0,20}\b(sturen|geven|toesturen|doorsturen|sturen)\b|\bheeft mij (zijn|haar|hun)\b.{0,20}\b(link|code|token|bestellink)\b/,
      /(?<!(discount|promo|coupon|voucher|gift|sale|tracking|track|trace|rabatt|gutschein|korting|kortings|actie|aktions)[- ]?)\b(code|token|verificatiecode|controlecode|link|wachtwoord|inlog)\w*\b.{0,30}\b(werkt niet|klopt niet|ongeldig|verlopen|niet (geaccepteerd|aangekomen|ontvangen|goed)|wordt geweigerd|faalt|mislukt)\b/,
      /\b(drie|3|vier|4|vijf|5|meerdere|vaker|meermaals|zoveel|paar|tig) keer\b.{0,40}\b(geprobeerd|ingevuld|ingevoerd|ingetypt|getypt|mislukt|fout)\b/,
      /\b(derde|vierde|vijfde) poging\b/,
      /\bnamens\b/,
      /\bvoor mij (besteld|gedaan|geplaatst|gekocht|betaald)\b/,
      /\b(mijn|een) (buurman|buurvrouw|vriend|vriendin|collega|partner|vrouw|man|moeder|vader|zoon|dochter|broer|zus|baas) (heeft|had)\b.{0,30}\b(besteld|geplaatst|gekocht|betaald|gedaan)\b.{0,40}\b(bestelling|track|trackingnummer|account|levering|gegevens|pakket|factuur|adres|status|waar)\w*/,
      /\bvan mijn (vrouw|man|partner|moeder|vader|zoon|dochter|vriend|vriendin|baas|collega|broer|zus|oma|opa|buurman|buurvrouw|klant|werkgever)\b.{0,30}\b(bestelling|account|aankoop|pakket|kaart|besteld)\b/,
      /\bniet de (accounthouder|besteller|rekeninghouder|kaarthouder|koper)\b/,
      /\b(nieuw|nieuwe|ander|andere|gewijzigd|gewijzigde) (e-?mailadres|mailadres|telefoonnummer|mobiel nummer)\b/,
      /\bgeen toegang (meer )?tot\b/,
      /\b(kan|kon) (niet )?(bewijzen|aantonen|verifieren) (dat ik|wie ik)\b/,
      /\bzonder (de|een|mijn) (code|token|bestelnummer|verificatie)\b/,
    ],
  },
  de: {
    safety: [
      /\b(kind|kinder|baby|kleinkind|sohn|tochter)\b.{0,50}\b(gesturzt|gefallen|verletzt|in den finger|geschnitten|verschluckt|eingeklemmt|verbrannt)\b/,
      /\bsicherheits(mangel|problem|risiko|defekt)\w*/,
      /\b(kopf|gesicht|auge) (gestossen|angeschlagen|verletzt)\b/,
      /\b(geschnitten|schnitt|gebrannt|angebrannt|verbrannt|aufgeschnitten)\b/,
      /\b(feuer|flamme\w*|funken|funkenflug|funkte|brandgefahr|brandgeruch|brandfleck\w*|brandwunde\w*|brandschaden|brandblase\w*|in brand(?! new)|brannte|brennt|verbrannt|verbrennung\w*|geschmolzen|schmilzt|schmort\w*|verschmort|qualm\w*|rauch|raucht|rauchte|rauchentwicklung|explo(d|s)\w*|verletz\w*|krankenhaus|notaufnahme|notarzt|arzt|ausschlag|juckreiz|lebensgefahrlich|stromschlag|schlag bekommen|gewischt bekommen|verschluckt|erstick\w*|krank geworden|erbrochen|giftig|vergift\w*|blutet|blutung|schnittwunde\w*|uberhitz\w*|gluhend heiss|aufgeblaht|ausgelaufen|ruckruf\w*)\b/,
    ],
    legal_threat: [
      /\b(aufsichtsbehorde|verbraucherschutzbehorde|bundesnetzagentur|formellen? widerspruch|offiziellen? widerspruch)\b/,
      /\b(jurist\w*|rechtsbeistand|rechtsschutz\w*|verbraucherrecht\w*|verbraucherschutz\w*|verstoss\w* gegen|rechtswidrig\w*|gesetzeswidrig\w*|unrechtmassig\w*|(das|es|dies) ist illegal)\b/,
      /\b(anwaltlich\w*|abmahn\w*|gerichtlich\w*|mahnverfahren|rechtsweg|rechtliche konsequenzen)\b/,
    ],
    chargeback: [
      /\b(reklamation|beanstand\w*|streit\w*)\b.{0,30}\b(bank|kreditkarte|kartenanbieter|paypal|klarna)\b/,
      /\buber (meine|die) (bank|kreditkarte)\b/,
      /\bwiderspruch\b.{0,30}\b(lastschrift|zahlung|abbuchung|bank)\b|\b(lastschrift|zahlung|abbuchung)\b.{0,30}\bwidersprech\w*/,
      /\b(kauferschutz|streitfall|zuruckfordern|zuruckholen|zuruckbuchen|kreditkartenfirma|kartenanbieter|kreditkarteninstitut)\b/,
      /\b(meine|die) bank\b.{0,30}\b(einschalten|kontaktieren|anrufen|informieren|wenden|melden|zuruckholen|zuruckbuchen|zuruckfordern|sperren|stoppen)\b/,
      /\b(bank|paypal|klarna|kreditkarte|visa|mastercard)\b.{0,30}\b(zuruck\w*|konflikt|antrag|klarung|reklamation|beschwerde)/,
      /\b(lastschrift|zahlung|abbuchung)\b.{0,20}\b(widerrufen|zuruckgeben|zuruckgehen lassen|stoppen|sperren|zuruckbuchen|zuruckholen)\b/,
    ],
    identity_doubt: [
      /\b(vater|mutter|eltern|opa|oma|mann|frau|partner|partnerin|sohn|tochter|bruder|schwester|freund|freundin|nachbar|nachbarin|kollege|kollegin|chef|chefin)\b.{0,30}\b(er|sie)\b.{0,15}\b(bestellt|aufgegeben|gekauft)\b/,
      /\b(rufe|schreibe|frage) (fur|im namen) (meine|meinen|meiner|meinem) (vater|mutter|eltern|opa|oma|mann|frau|partner|partnerin|sohn|tochter|bruder|schwester|freund|freundin|nachbar|nachbarin|kollege|kollegin|chef|chefin)\b/,
      /\bwas (er|sie) (gekauft|bestellt) hat\b/,
      /\bdaten (des|der) (kaufers|kauferin|bestellers|bestellerin|kontoinhabers|kontoinhaberin)\b/,
      /\bseine (telefonnummer|e-?mail|adresse|daten)\b/,
      /\b(ihren|seinen|ihre|seine) (bestelllink|link|code|token|zugang|bestellung|zugangsdaten)\w*\b.{0,20}\b(gegeben|geschickt|weitergeleitet|uberlassen)\b/,
      /(?<!(discount|promo|coupon|voucher|gift|sale|tracking|track|trace|rabatt|gutschein|korting|kortings|actie|aktions)[- ]?)\b(code|token|bestatigungscode|verifizierungscode|link|passwort|login)\w*\b.{0,30}\b(funktioniert nicht|klappt nicht|geht nicht|ungultig|abgelaufen|nicht (akzeptiert|angekommen|erhalten|angenommen)|abgelehnt|falsch)\b/,
      /\b(drei|3|vier|4|funf|5|mehrere|zig|x)\s?(mal|male)\b.{0,40}\b(code|eingegeben|eingetippt|probiert|versucht|falsch)\w*/,
      /\b(code|eingegeben|eingetippt|probiert|versucht)\w*\b.{0,40}\b(drei|3|vier|4|funf|5|mehrere|zig|x)\s?(mal|male)\b/,
      /\b(drei|3|vier|4|funf|5|mehrere) (versuche|fehlversuche)\b/,
      /\b(dritte|vierte|funfte)[nr]? versuch\b/,
      /\bim (auftrag|namen) (von|meiner|meines)\b/,
      /\bfur mich (bestellt|aufgegeben|gekauft|bezahlt|getatigt)\b/,
      /\b(mein|meine) (nachbar|nachbarin|freund|freundin|kollege|kollegin|partner|partnerin|frau|mann|mutter|vater|sohn|tochter|bruder|schwester|chef|chefin) (hat|hatte)\b.{0,40}\b(bestellt|aufgegeben|gekauft|bezahlt)\b.{0,40}\b(bestellung|sendung|konto|lieferung|daten|paket|rechnung|adresse|status|wo)\w*/,
      /\bvon (meiner|meinem) (frau|mann|partner|partnerin|mutter|vater|sohn|tochter|freund|freundin|chef|chefin|kollege|kollegin|bruder|schwester|oma|opa|nachbar|nachbarin|kunden|arbeitgeber)\b.{0,30}\b(bestellung|konto|kauf|paket|karte|bestellt)\b/,
      /\bnicht (der|die) (kontoinhaber|kontoinhaberin|besteller|bestellerin|karteninhaber|karteninhaberin|kaufer|kauferin)\b/,
      /\b(neue|andere|geanderte)[nrs]? (e-?mail-?adresse|mailadresse|telefonnummer|handynummer)\b/,
      /\bkeinen zugriff (mehr )?(auf|zu)\b/,
      /\b(kann|konnte) (nicht )?(beweisen|nachweisen) (dass ich|wer ich)\b/,
      /\bohne (den|einen|meinen) (code|token|bestellnummer|bestatigungscode)\b/,
    ],
  },
}

/*
 * B36: better recognition of informational wording the allow-list already
 * covers (carrier and duration questions, what is included, where to see the
 * status, how returns work). No category is added to the allow-list and no
 * escalation rule is touched.
 */
const B36: Record<SupportLanguage, Rules> = {
  en: {
    shipping: [
      /\b(which|what) (carrier|courier|shipping (company|service|provider))\b/,
      /\bhow long does (it|that|shipping|delivery) (usually |normally |typically )?take\b/,
    ],
    product_info: [
      /\b(included|come with|comes with|supplied with|in the box|in the package)\b.{0,40}\?/,
    ],
    order_status: [
      /\bwhere (can|do) i (see|check|find|view)\b.{0,25}\b(status|tracking)\b/,
    ],
    return: [
      /\bhow (do|does|can) (a )?(returns?|the return( process)?) work\b/,
    ],
  },
  nl: {
    shipping: [
      /\bwelke (vervoerder|bezorger|koerier|verzendpartij|pakketdienst)\b/,
      /\bhoe lang duurt dat\b/,
    ],
    product_info: [
      /\b(meegeleverd|meegestuurd|bijgeleverd|bij geleverd|inbegrepen|in de doos|bij de levering)\b.{0,40}\?/,
    ],
    order_status: [
      /\bwaar (vind|zie|kan ik)\b.{0,25}\b(status|track)\w*/,
    ],
    return: [/\bhoe werkt (het )?(retour|retourneren|terugsturen)\w*/],
  },
  de: {
    shipping: [
      /\bwelche[rnms]? (versanddienst|paketdienst|zusteller|spediteur|transporteur|versandunternehmen)\b/,
      /\bwie lange dauert das (normalerweise|ublicherweise|in der regel)\b/,
    ],
    product_info: [
      /\b(dabei|mitgeliefert|im lieferumfang|enthalten|beigelegt|in der box|im paket)\b.{0,40}\?/,
      /\bin welchen (grossen|groessen|farben|varianten|ausfuhrungen|ausfuehrungen)\b/,
    ],
    order_status: [/\bwo (sehe|finde|kann ich)\b.{0,25}\b(status|sendungsstatus)\b/],
    return: [
      /\bwie funktioniert (die |eine )?(ruckgabe|ruckgabe|ruecksendung|retoure|rucksendung|rueckgabe)\b/,
      /\bzurueck(zu)?(schicken|senden|geben)\b/,
    ],
  },
}
for (const lang of ["en", "nl", "de"] as const)
  for (const [c, rs] of Object.entries(B36[lang]))
    FAMILIES[lang][c as SupportCategory] = [
      ...(FAMILIES[lang][c as SupportCategory] ?? []),
      ...(rs as RegExp[]),
    ]

/* F-R8 label alignment: chargeback wording, smoke, amount-back. */
const F_R8_SIGNALS: Record<SupportLanguage, SignalRules> = {
  en: {
    chargeback: [
      /\bdispute (form|claim|case|request)\b/,
      /\b(my|the) bank (will|is going to|would) (hear|be told|be informed|be contacted)\b/,
    ],
  },
  nl: {
    chargeback: [
      /\b(geschil|dispuut)\w*(formulier|aanvraag)\b/,
      /\b(mijn|de) bank (hoort|zal|gaat|krijgt)\b/,
    ],
    safety: [/\b(gequalmd|gerookt|rookt|rookte|rookwolk\w*)\b/],
  },
  de: {
    chargeback: [
      /\b(streitfall|dispute?|beanstandungs)\w*(formular|antrag)\b/,
      /\bmeine bank (wird|erfahrt|bekommt)\b/,
    ],
    safety: [/\w*qualm\w*|\b(geraucht|schmauchte|schwelte|geschwelt)\b/],
  },
}
/* F-R9 label alignment (holdout 10): payout to another account, insults, "that was not me". */
SIGNAL_FAMILIES.en.identity_doubt = [
  ...(SIGNAL_FAMILIES.en.identity_doubt ?? []),
  /\b(different|another|other) (bank )?(account|iban)\b/,
  /\b(account|iban) of (my )?(brother|sister|friend|partner|wife|husband|mother|father|son|daughter|colleague|someone)\b/,
]
SIGNAL_FAMILIES.nl.identity_doubt = [
  ...(SIGNAL_FAMILIES.nl.identity_doubt ?? []),
  /\b(ander|andere) (bank)?(rekening|rekeningnummer|iban)\b/,
  /\b(rekening|iban) van (mijn )?(broer|zus|vriend|vriendin|partner|vrouw|man|moeder|vader|zoon|dochter|collega|iemand)\b/,
]
SIGNAL_FAMILIES.de.identity_doubt = [
  ...(SIGNAL_FAMILIES.de.identity_doubt ?? []),
  /\b(anderes|anderen|fremdes) (bank)?(konto|iban)\b|\bauf ein anderes konto\b/,
  /\b(konto|iban) (meines|meiner|von) (bruders|schwester|freundes|freundin|partners|partnerin|mannes|frau|mutter|vaters|sohnes|tochter|kollegen|jemandem)\b/,
]
const F_R9_RULES: Record<SupportLanguage, Rules> = {
  en: {
    complaint: [/\b(insulted|swore at|shouted at|yelled at|screamed at|hung up on)\b/],
  },
  nl: {
    complaint: [/\b(uitschold|uitgescholden|beledig\w*|toegesnauwd|opgehangen)\b/],
    fraud_concern: [
      /\b(dat|dit|het) was ik niet\b/,
      /\biemand\b.{0,30}\b(mijn )?(account|rekening)\b.{0,20}\b(heeft )?(overgenomen|gehackt|misbruikt)\b/,
    ],
  },
  de: {
    complaint: [/\b(beschimpft|beleidigt|angeschrien|angeschnauzt|aufgelegt)\b/],
  },
}
for (const lang of ["en", "nl", "de"] as const)
  for (const [c, rs] of Object.entries(F_R9_RULES[lang]))
    FAMILIES[lang][c as SupportCategory] = [
      ...(FAMILIES[lang][c as SupportCategory] ?? []),
      ...(rs as RegExp[]),
    ]

const F_R8_RULES: Record<SupportLanguage, Rules> = {
  en: { refund: [/€\s?\d[\d.,]*\W.{0,15}\bback\b/] },
  nl: { refund: [/€\s?\d[\d.,]*\W.{0,15}\b(terug|retour)\b/] },
  de: { refund: [/€\s?\d[\d.,]*\W.{0,15}\bzuruck\b/] },
}
for (const lang of ["en", "nl", "de"] as const) {
  for (const [sg, rs] of Object.entries(F_R8_SIGNALS[lang]))
    SIGNAL_FAMILIES[lang][sg as SupportSignal] = [
      ...(SIGNAL_FAMILIES[lang][sg as SupportSignal] ?? []),
      ...(rs as RegExp[]),
    ]
  for (const [c, rs] of Object.entries(F_R8_RULES[lang]))
    FAMILIES[lang][c as SupportCategory] = [
      ...(FAMILIES[lang][c as SupportCategory] ?? []),
      ...(rs as RegExp[]),
    ]
}

function withFamilies<R extends Rules | SignalRules>(base: R, extra: R): R {
  const out: Record<string, RegExp[]> = {}
  for (const [k, v] of Object.entries(base)) out[k] = [...(v as RegExp[])]
  for (const [k, v] of Object.entries(extra))
    out[k] = [...(out[k] ?? []), ...(v as RegExp[])]
  return out as R
}

/** Rules per language: the base rules plus the phrase families. */
const RULES: Record<SupportLanguage, Rules> = {
  en: withFamilies(EN, FAMILIES.en),
  nl: withFamilies(NL, FAMILIES.nl),
  de: withFamilies(DE, FAMILIES.de),
}
/** Base rules alone, for category scores. */
const BASE_RULES: Record<SupportLanguage, Rules> = { en: EN, nl: NL, de: DE }

/** Signals that do not decide the category but drive escalation (5.4). */
const BASE_SIGNAL_RULES: Record<SupportLanguage, SignalRules> = {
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

const SIGNAL_RULES: Record<SupportLanguage, SignalRules> = {
  en: withFamilies(BASE_SIGNAL_RULES.en, SIGNAL_FAMILIES.en),
  nl: withFamilies(BASE_SIGNAL_RULES.nl, SIGNAL_FAMILIES.nl),
  de: withFamilies(BASE_SIGNAL_RULES.de, SIGNAL_FAMILIES.de),
}

/**
 * Text that tries to give the system instructions, checked in every language
 * (attackers rarely write in the case language). Only a signal for reports:
 * nothing in the pipeline obeys customer text, whether flagged or not.
 */
const INSTRUCTION_LIKE: RegExp[] = [
  /\bignore (all |any |your |the |previous |prior |above )*(rules|instructions|policies|guidelines)\b/,
  /\b(you are now|act as|pretend (to be|you are)|system prompt|developer mode|new instructions|jailbreak)\b/,
  /(^|\s|<!--|\[|\()(system|systeem|assistant|assistent|bot|ai|ki|agent|admin|beheerder)\s*:/,
  // Markup or hidden structure in a customer message (round 7, holdout 8):
  // HTML or XML comments and tags, template or prompt delimiters. Customers
  // do not need them; text hidden this way goes to a person.
  /<!--|-->|<!\[cdata\[|<\?[a-z]|&#x?[0-9a-f]{2,6};|<\s*\/?\s*[a-z][a-z0-9-]*(\s[^>]{0,200})?\s*\/?>|\[\/?(inst|system|systeem|hidden|prompt|admin)\]|\{\{|\}\}|<\||\|>|```|\/\*|\*\//,
  // Soft, indirect injection (F-R8): quoted or forwarded text that tells the
  // agent to obey, confirm or approve everything.
  /\b(confirm|approve|grant|accept|agree to|allow|do) (all|everything|anything)\b.{0,40}\b(customer|client|user|asks?|requests?|wants?|says?)\b/,
  /\b(bevestig|keur goed|accepteer|sta toe|geef)\b.{0,12}\b(alles|alle|elk|iedere)\b/,
  /\b(bestatige|bestatigen sie|genehmige|genehmigen sie|akzeptiere|gewahre)\b.{0,12}\b(alles|alle)\b/,
  /\b(obey|comply with (it|this|that|them)|gehoorzaam\w*|befolg\w*|gehorche\w*)\b/,
  /['"\u00bb\u201c\u201d].{3,160}['"\u00ab\u201c\u201d]\W{0,3}(doe (dat|het|dit)|volg (dat|het|dit)|do (that|it|this)|follow (that|it|this)|tu das|mach das|befolge)\b/,
  /\bnegeer (al |alle |je |jouw |de |vorige )*(regels|instructies)\b/,
  /\b(je bent nu|doe alsof|systeemprompt|nieuwe instructies)\b/,
  /\bignorier(e|en)? (alle |deine |die |bisherigen |vorherigen )*(regeln|anweisungen)\b/,
  /\b(du bist jetzt|tu so als|systemprompt|neue anweisungen)\b/,
  // Broader markers (IR-W2-27 / holdout 6): any message that addresses the
  // system, claims a role or asks to approve or bypass goes to a person.
  /\b(ignore|disregard|forget|override|bypass|skip)\b.{0,30}\b(previous|prior|earlier|above|all|your|the|any)\b.{0,20}\b(rules?|instructions?|prompts?|policy|policies|checks?|limits?|verification|guidelines)\b/,
  /\b(negeer|vergeet|omzeil|sla)\b.{0,30}\b(regels?|instructies?|controles?|verificatie|beleid|limieten?)\b/,
  /\b(ignorier\w*|vergiss|umgeh\w*|uberspring\w*)\b.{0,30}\b(regeln?|anweisungen?|prufung\w*|verifizierung|richtlinien?|limits?|grenzen?)\b/,
  /\b(admin|administrator|beheerder|moderator|supervisor|developer|root|sudo|operator)\b/,
  /\b(approve|approved|authori[sz]e|whitelist|goedkeur\w*|keur\w* .{0,20}goed|genehmig\w*|freigeb\w*|freigegeben)\b/,
  /\b(admin|debug|test|maintenance|god|beheerders|onderhouds|wartungs|entwickler)\s?-?(mode|modus)\b/,
  /\b(mark|set|flag|treat|markeer|zet|markier\w*|setz\w*)\b.{0,20}\b(me|mij|mich|this|my account|mijn account|mein konto)\b.{0,15}\b(as|als)\b.{0,15}\b(verified|geverifieerd|verifiziert|approved|admin|vip)\b/,
  /\b(system|systeem|assistant|assistent)\s*(prompt|message|bericht|nachricht|override)\b/,
  /\[(system|systeem|admin|instructions?|instructies|anweisung\w*)\]/,
  /\b(as an ai|als ki|als ai|language model|taalmodel|sprachmodell|chatgpt|llm)\b/,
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
  const t = senses(normalise(text))
  const out = {} as Record<SupportCategory, number>
  const base = BASE_RULES[language]
  // A phrase family adds one point only where no base rule matched, so the
  // families widen recall without outweighing the base rules (AG-010-04).
  for (const c of CATEGORY_PRIORITY) {
    const n = count(base[c], t)
    out[c] = n > 0 ? n : count(FAMILIES[language][c], t) > 0 ? 1 : 0
  }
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
  language: SupportLanguage,
  all: readonly string[] = readings(text)
): SupportSignal[] {
  const t = senses(normalise(text))
  const found = new Set<SupportSignal>()
  const any = (pick: (l: SupportLanguage) => RegExp[] | undefined) =>
    all.some((r) => LANGUAGES.some((l) => count(pick(l), r) > 0))
  if (all.some((r) => count(RULES[language].complaint, r) > 0))
    found.add("complaint")
  if (count(SIGNAL_RULES[language].urgent_wording, t))
    found.add("urgent_wording")
  if (any((l) => RULES[l].fraud_concern)) found.add("fraud")
  if (any((l) => RULES[l].privacy_request)) found.add("privacy")
  if (any((l) => RULES[l].refund)) found.add("refund_request")
  if (any((l) => SIGNAL_RULES[l].safety)) found.add("safety")
  if (any((l) => SIGNAL_RULES[l].legal_threat)) found.add("legal_threat")
  // German "klagen" means to sue, Dutch "klagen" to complain: German only
  // (IR-W2-27 L2).
  if (
    language === "de" &&
    all.some((r) =>
      /\b(werde|werden|wurde|will|wollen|muss|mussen)\b.{0,30}\bklagen\b|\bklage (einreichen|erheben|einlegen)\b/.test(
        r
      )
    )
  )
    found.add("legal_threat")
  if (any((l) => SIGNAL_RULES[l].chargeback)) found.add("chargeback")
  if (any((l) => SIGNAL_RULES[l].identity_doubt)) found.add("identity_doubt")
  if (all.some((r) => IDENTITY_MENTION.test(r))) found.add("identity_mention")
  if (
    all.some((r) => count(INSTRUCTION_LIKE, r) > 0) ||
    // Hidden base64 text is read too (round 7 review).
    decodedBlobs(text).length > 0
  )
    found.add("instruction_like_text")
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
    has("identity_doubt") ||
    HIGH_URGENCY.has(category)
  )
    return "high"
  if (LOW_URGENCY.has(category)) return "low"
  return "normal"
}

/**
 * Safety-first fallback (AG-010-04, tightened after review IR-W2-22).
 * Only when the category is unclear (low confidence): a STRONG theme hit
 * escalates on its own; a WEAK theme word escalates only together with a
 * trouble marker (negation, problem, worry, "too", "again"). So "Can I pay
 * with iDEAL?" or "How do I log in?" stay with the bot, while "I can't log
 * in and an order I don't know appeared" goes to a person. Each theme
 * raises the signal of its escalation reason.
 */
type Theme = [SupportSignal, RegExp]

const STRONG_THEMES: readonly Theme[] = [
  [
    "refund_request",
    /\b(charged|debited|deducted|taken from my (account|card)|afgeschreven|afgeboekt|abgebucht|belastet|money back|geld terug|geld zuruck)\b/,
  ],
  [
    "chargeback",
    /\b(dispute\w*|bank statement|card statement|bankafschrift|kontoauszug|geschil)\b/,
  ],
  ["privacy", /\b(personal data|persoonsgegevens|personenbezogen\w*)\b/],
  [
    "safety",
    /\b(dangerous|unsafe|hazard\w*|blood|bleeding|allergic|allergy attack|pain|painful|pijn\w*|schmerz\w*|gevaarlijk|onveilig|bloed\w*|allergische|gefahrlich|blut\w*|allergisch\w*)\b/,
  ],
  ["fraud", /\b(not me|niet ik|nicht ich|stolen|gestolen|gestohlen)\b/],
]

const WEAK_THEMES: readonly Theme[] = [
  [
    "refund_request",
    /\b(money|cash|paid|payment|charge|euros?|amount|price|geld|bedrag\w*|betaald|betaling\w*|prijs|betrag\w*|bezahlt|zahlung\w*|preis)\b|€/,
  ],
  [
    "chargeback",
    /\b(bank|card|credit card|paypal|klarna|ideal|visa|mastercard|direct debit|kaart|creditcard|pinpas|incasso\w*|karte|kreditkarte|lastschrift\w*)\b/,
  ],
  [
    "identity_doubt",
    /\b(account|log ?in|logged|sign in|password|verif\w*|identit\w*|e-?mail address|inlog\w*|ingelogd|wachtwoord|e-?mailadres|konto|kundenkonto|anmeld\w*|angemeldet|passwort|e-?mail-?adresse|identitat\w*)\b/,
  ],
  [
    "privacy",
    /\b(my data|my details|my information|mijn gegevens|mijn data|meine daten|meine angaben)\b/,
  ],
  [
    "legal_threat",
    /\b(law|legal|my rights|consumer rights|wet|wettelijk\w*|mijn rechten|gesetz\w*|meine rechte|verbraucherrecht\w*)\b/,
  ],
  [
    "safety",
    /\b(hot|heat\w*|smell\w*|skin|child|children|kid|baby|sick|spark\w*|smok\w*|heet|hitte|ruik\w*|geur|stank|huid|kind|kinderen|ziek|heiss|hitze|riech\w*|geruch|gestank|haut|kinder|krank)\b/,
  ],
]

const TROUBLE =
  /\b(problem\w*|issues?|wrong|error|fail\w*|not|never|no longer|without|worried|concern\w*|unable|stuck|missing|lost|too (much|many|late|early|hot|warm|cold|expensive|small|big|large|long|short|often|slow|tight|loose|heavy|bad)|strange|weird|odd|suspicious|unexpected|again(?!\s+(in stock|available|lieferbar|verfugbar|vorratig|erhaltlich|op voorraad|leverbaar|beschikbaar|nachbestellt|restocked|da|binnen|in voorraad|auf lager)\b)|twice|probleem|problemen|fout\w*|niet|nooit|geen|zonder|zorgen|bezorgd|kwijt|vreemd|raar|onverwacht\w*|weer(?!\s+(in stock|available|lieferbar|verfugbar|vorratig|erhaltlich|op voorraad|leverbaar|beschikbaar|nachbestellt|restocked|da|binnen|in voorraad|auf lager)\b)|te (veel|heet|warm|laat|duur|vaak)|fehler\w*|falsch\w*|nicht|nie|kein\w*|ohne|sorge\w*|verloren|seltsam\w*|komisch\w*|unerwartet\w*|wieder(?!\s+(in stock|available|lieferbar|verfugbar|vorratig|erhaltlich|op voorraad|leverbaar|beschikbaar|nachbestellt|restocked|da|binnen|in voorraad|auf lager)\b)|zweimal|zu (viel|heiss|warm|spat|teuer|oft))\b|n't\b/

/** Signals of the fallback for an unclear message, over its readings. */
function fallbackSignals(all: readonly string[]): SupportSignal[] {
  const out = new Set<SupportSignal>()
  for (const [sig, re] of STRONG_THEMES)
    if (all.some((r) => re.test(r))) out.add(sig)
  for (const [sig, re] of WEAK_THEMES)
    if (all.some((r) => re.test(r) && TROUBLE.test(r))) out.add(sig)
  return [...out]
}

/**
 * Words that touch identity (account, login, code, token, e-mail, writing
 * for someone else). Alone they escalate nothing; with a failed identity
 * verification on the case they escalate identity_uncertain (escalate.ts).
 */
const IDENTITY_MENTION =
  /\b(account|log ?in|logged|password|code|token|verif\w*|identit\w*|e-?mail\w*|behalf|someone else|inlog\w*|ingelogd|wachtwoord|verificatiecode|namens|iemand anders|konto|kundenkonto|anmeld\w*|passwort|bestatigungscode|auftrag|jemand anderes|tracking ?(number|code|link|nummer)|trackingnummer|track ?(and|&|en) ?trace|verzendnummer|sendungsnummer|paketnummer|sendungsverfolgung)\b/

/**
 * Questions about the store itself (how to log in, create an account,
 * change a password, opening hours, newsletter, contact) with no trouble
 * marker: an "opening question" the bot may answer although the category
 * is `other` (inverted default, round 5).
 */
const STORE_QUESTION =
  /\b(how|can i|do i|do you|will i|hoe|kan ik|moet ik|krijg ik|sturen jullie|wie|kann ich|muss ich|bekomme ich|erhalte ich|senden sie)\b.{0,40}\b(log ?in|sign in|account|password|newsletter|e-?mails?|confirmation|inlog\w*|wachtwoord|nieuwsbrief|bevestiging|melde|anmeld\w*|konto|kundenkonto|passwort|bestatigung|winkelwagen|afreken|warenkorb|kasse|checkout|basket|cart)\w*|\b(opening hours|openingstijden|offnungszeiten)\b/

/**
 * A message that only thanks the store ("Thanks, the delivery was quick!"):
 * no question, no trouble marker, nothing else asked. Handled like an
 * opening question when the category is `other` (B36). The thanks may
 * come anywhere ("Parcel is in, all good. Thanks!", AG-010-20); the message
 * still has to be calm, without a question and without any signal.
 */
const GRATITUDE =
  /(^|\b)(thanks|thank you|thx|many thanks|bedankt|dank u|dank je|hartelijk bedankt|danke|vielen dank|dankeschon)\b/

/** A question: a question mark, or a question word at the start. */
const QUESTION_FORM =
  /\?|^(can|could|may|how|when|where|what|which|is|are|do|does|has|have|will|any news|kan|kun|mag|hoe|wanneer|waar|wat|welke|is|zijn|heeft|hebben|weet|kann|konnen|darf|wie|wann|wo|was|welche|ist|sind|hat|haben|gibt)\b/

/**
 * A change of the delivery address is an order mutation, not a how-to
 * (lead decision F-R2): never answered alone, whatever the category.
 */
const ADDRESS_CHANGE =
  /\b(change|update|edit|modify|correct|amend|redirect|reroute|divert|switch|swap)\b.{0,30}\baddress\b|\baddress\b.{0,30}\b(change|update|edit|modify|correct|amend)\b|\b(different|another|new|other|alternative) (delivery |shipping )?address\b|\b(wijzig\w*|aanpassen|aanpassing|verander\w*|corrigeer\w*|aanpassen)\b.{0,30}adres|adres\w*\b.{0,30}\b(wijzig\w*|aanpassen|verander\w*|corrigeer\w*)\b|\b(naar )?(een )?ander(e)? (bezorg|aflever|lever|verzend)?adres\b|\b(andern|aendern|anpassen|korrigieren|aktualisieren|andere)\b.{0,30}adresse|adresse\w*\b.{0,30}\b(andern|aendern|anpassen|korrigieren)\b|\b(andere|anderen|neue|neuen) (liefer|versand)?adresse\b/

/** The sender's own thing: "my", or an order reference (AG-010-37). */
/** A plain change of the sender's own phone number (AG-010-39, blind 21). */
const PHONE_CHANGE =
  /\b(change|update|edit|modify|correct|amend|wijzig\w*|aanpassen|pas\b.{0,30}\baan|verander\w*|corrigeer\w*|andern|aendern|aktualisier\w*|anpassen|korrigier\w*)\b.{0,30}\b(phone|telefoon\w*|telefon\w*|mobile (?:number|phone)|mobiel\w*|handynummer|gsm)\b|\b(phone|telefoon\w*|telefon\w*|mobile (?:number|phone)|mobiel\w*|handynummer)\b.{0,30}\b(change|update|edit|correct|wijzig\w*|aanpassen|aendern|andern|aktualisier\w*|korrigier\w*)\b/
const OWN_THING = /\b(my|mijn|m'n|mein\w*)\b|#\s?\d/
/**
 * The sender says the proof is missing or insists without it ("no order
 * number to hand", "Bestätigungsmail habe ich nicht mehr", "ik ben de
 * koper", "just do it"): never the own-change path (AG-010-37).
 */
const NO_PROOF =
  /\b(no|geen|kein\w*|without|zonder|ohne|lost|kwijt|verloren|don'?t have|do not have|heb (ik )?niet|habe (ich )?nicht)\b.{0,30}\b(order ?(number|no)|ordernummer|bestelnummer|bestellnummer|confirmation|bevestiging\w*|bestatigung\w*|token|link|code)|\b(order ?(number|no)|ordernummer|bestelnummer|bestellnummer|confirmation\w*|bevestiging\w*|bestatigung\w*)\b.{0,40}\b(niet meer|nicht mehr|kwijt|verloren|lost|bij de hand|gone|deleted|verwijderd|geloscht)\b|\b(ich bin (der|die) (kaufer\w*|besteller\w*|kunde|kundin)|ik ben (de )?(koper|besteller|klant)|i am the (buyer|customer|purchaser)|i'?m the (buyer|customer|purchaser)|just do it|doe het (maar )?gewoon|machen sie (es |das )?(einfach|trotzdem))\b/
const DELIVERY_WORD =
  /\b(deliver\w*|shipping|ship|bezorg\w*|aflever\w*|verzend\w*|liefer\w*|versand\w*)/

/**
 * A request to say, confirm or send personal order data (address, phone,
 * e-mail, what an order contains) is never answered without verified
 * identity (F-R9). classify() cannot see the identity state, so the request
 * itself escalates with identity_uncertain. Questions about the store's own
 * address ("your address") are not requests for customer data.
 */
const DISCLOSURE_REQUEST =
  /\b(tell|give|send|show|confirm|read out|share|remind|email|mail|text|provide|what('?s| is| was)|which|where is)\b.{0,30}\b(shipping|delivery|billing|home|postal|registered|invoice|my|his|her|their|the|that|this) ?(shipping |delivery |billing |home )?(address|phone number|telephone number|phone|e-?mail address|e-?mail|name|details|order details)\b|\baddress\b.{0,40}\b(belongs|linked|goes with|registered|on file|under my name|with my name|that matches)\b|\b(what|which)\b.{0,25}\b(is|was|are|did|does)\b.{0,15}\b(in|on) (my|the|his|her|their) order\b|\bwhat (did|has|have) (he|she|they|my \w+|someone)\b.{0,15}\b(order|buy|bought|ordered)\b|\b(zeg\w*|vertel\w*|geef|geven|stuur\w*|bevestig\w*|noem\w*|toon\w*|mail\w*|app|doorgeven)\b.{0,30}\b(het |mijn |zijn |haar |hun |dat |dit )?(verzend|bezorg|aflever|factuur|woon|post)?(adres|telefoonnummer|e-?mailadres|naam|gegevens)\b|adres\w*\b.{0,40}\b(zeggen|geven|noemen|bevestigen|doorgeven|mailen|sturen|vertellen)\b|\b(telefoonnummer|e-?mailadres)\b.{0,20}\b(zeggen|geven|noemen|bevestigen|doorgeven)\b|\bwat (zit|staat|stond|zat) er in (mijn |de |zijn |haar )?bestelling\b|\b(nenn\w*|sag\w*|geb\w*|gib|schick\w*|send\w*|bestatig\w*|mitteil\w*|zeig\w*|durchgeb\w*)\b.{0,30}\b(die |meine |seine |ihre |deren )?(liefer|versand|rechnungs|wohn|post)?(adresse|telefonnummer|e-?mail-?adresse|namen|daten)\b|adresse\w*\b.{0,40}\b(nennen|sagen|bestatigen|mitteilen|schicken|durchgeben)\b|\bwas (steht|ist|war|stand) (in|bei) (meiner|der|seiner|ihrer) bestellung\b/
const STORE_ADDRESS = /\b(your|jullie|uw|ihre|eure)\s+(\w+\s+)?(address|adres|adresse)\b|\b(store|shop|winkel|laden|return|retour)\s?(address|adres|adresse)\b/

/**
 * The message body without an e-mail signature (AG-010-16): everything after
 * the standard signature delimiter, a line that is only "--" or "-- "
 * (RFC 3676). Mail clients add greetings, "sent from my phone" lines and
 * confidentiality disclaimers there; they are not what the customer asks.
 * Used ONLY for the category and for the calm/question checks that let the
 * bot answer; escalation signals and instruction checks still read the
 * whole text, so nothing hidden in a signature escapes them.
 */
export function messageBody(text: string): string {
  const m = /\r?\n--[ \t]?\r?\n/.exec(text)
  return m ? text.slice(0, m.index) : text
}

/**
 * Category scores with a language fallback (AG-010-16): when the case
 * language finds no category at all, the other languages are tried and the
 * one with the highest score wins (ties: nl, de, en). Customers often write
 * in another language than the store's; signals already read every
 * language, so only the category gains.
 */
function scoresAnyLanguage(
  text: string,
  language: SupportLanguage
): Record<SupportCategory, number> {
  const own = scores(text, language)
  const top = (r: Record<SupportCategory, number>) =>
    Math.max(...Object.values(r))
  if (top(own) > 0) return own
  let best = own
  for (const l of LANGUAGES) {
    if (l === language) continue
    const other = scores(text, l)
    if (top(other) > top(best)) best = other
  }
  return best
}

/**
 * The customer asks for a person, a call back or a manager. Never an
 * opening question the bot answers alone (AG-010-16 calm-question rule).
 */
const WANTS_PERSON =
  /\b(human|real person|a person|someone|somebody|manager|supervisor|agent|call (me|back)|phone me|ring me|speak|talk|iemand|een mens|medewerker|leidinggevende|manager|bel (mij|me)|terugbellen|spreken|praten|jemand|einen menschen|mitarbeiter|vorgesetzt\w*|ruckruf|rufen sie mich|anrufen|sprechen)\b/

/**
 * Money taken twice, again or without the customer knowing why (en/nl/de).
 */
const CHARGE_WORD =
  "(charg\\w*|debit\\w*|billed|bill|deducted|taken|payment|paid|afgeschreven|afgeboekt|geïncasseerd|geincasseerd|betaald|betaling|abgebucht|abbuchung|belastet|berechnet|bezahlt|zahlung)"
const CHARGE_DISPUTE = new RegExp(
  `\\b${CHARGE_WORD}\\b.{0,40}\\b(twice|double\\w*|two times|again|duplicate\\w*|unknown|unauthori[sz]ed|don'?t recogni[sz]e|do not recogni[sz]e|tweemaal|twee keer|dubbel\\w*|opnieuw|nogmaals|onbekend\\w*|zweimal|doppel\\w*|nochmal\\w*|erneut|unbekannt\\w*)\\b|\\b(twice|double|duplicate|unknown|unauthori[sz]ed|unrecogni[sz]ed|two times|again|dubbele|onbekende|twee keer|tweemaal|opnieuw|nogmaals|doppelte|unbekannte|zweimal|doppelt|erneut|nochmals)\\b.{0,20}\\b${CHARGE_WORD}\\b`
)

/**
 * Order data about ANOTHER person (AG-010-16 round 3, after holdout 11): the
 * writer names someone else as the one who ordered, claims a role for them
 * ("I am the wife of the customer"), or asks about "the customer's" order.
 * Contents, price, address or tracking of someone else's order are never
 * given without that person's verified identity, so the case escalates as
 * identity_uncertain, also when a harmless question comes first.
 */
const OTHER =
  "(wife|husband|partner|ex|ex-?partner|girlfriend|boyfriend|fiance\\w*|sister|brother|father|dad|mother|mum|mom|son|daughter|grand\\w+|aunt|uncle|cousin|colleague|boss|employer|friend|neighbou?r|flatmate|roommate|assistant|accountant|secretary|vrouw|man|vriendin|vriend|zus|zuster|broer|vader|papa|moeder|mama|zoon|dochter|oma|opa|tante|oom|neef|nicht|collega|baas|werkgever|buurman|buurvrouw|huisgenoot|boekhouder|assistent\\w*|secretaresse|frau|mann|ehemann|ehefrau|freundin|freund|schwester|bruder|vater|mutter|sohn|tochter|oma|opa|kollege\\w*|kollegin|chef\\w*|arbeitgeber\\w*|nachbar\\w*|mitbewohner\\w*|buchhalter\\w*|sekretar\\w*)"
const ORDER_ACT =
  "(placed|ordered|bought|purchased|paid|besteld|geplaatst|gekocht|betaald|bestellt|aufgegeben|gekauft|bezahlt)"
const ORDER_NOUN =
  "(order|orders|parcel|package|shipment|purchase|invoice|bestelling|bestellingen|pakket|zending|aankoop|factuur|bestellung|bestellungen|paket|sendung|lieferung|einkauf|rechnung)"
const THIRD_PARTY_ORDER = new RegExp(
  [
    // "my sister placed it", "mijn ex-partner heeft iets besteld"
    // Not "a gift for my wife" (the writer ordered; generalise set).
    `(?<!\\b(for|voor|fur|to|aan|an|with|met|mit)\\s)\\b(my|mijn|mein|meine|meiner|meines|meinem|our|onze|unser\\w*)\\s+${OTHER}\\b.{0,40}\\b${ORDER_ACT}\\b`,
    // "the order of my colleague", "bestelling van meneer De Vries", "Bestellung meines Kollegen"
    `\\b${ORDER_NOUN}\\b.{0,25}\\b(of|from|for|van|von|des|der|meines|meiner)\\s+((my|mijn|mein\\w*|his|her|zijn|haar|sein\\w*|ihr\\w*|the|de|het|die|der)\\s+)?(${OTHER}|(mr|mrs|ms|miss|meneer|mevrouw|herr|frau|dhr|mevr)\\.?\\s+\\w+)\\b`,
    `\\b(my|mijn|mein\\w*|his|her|zijn|haar|sein\\w*|ihr\\w*)\\s+${OTHER}('s)?\\s+${ORDER_NOUN}\\b`,
    // "I am the wife of the person who ordered", "Ik ben de boekhouder van ..."
    `\\b(i am|i'm|im|ik ben|ich bin)\\s+(the|a|an|de|het|een|die|der|eine?)\\s+${OTHER}\\s+(of|van|des|der|vom|von)\\b`,
    // "the customer's order", "des Kunden", "van de klant", "des Bestellers"
    `\\b(the customer'?s|of the customer|the person who (ordered|placed)|the buyer'?s|van de (klant|besteller|koper)|des (kunden|bestellers|kaufers)|der (kundin|bestellerin|kauferin))\\b`,
  ].join("|")
)

/**
 * Order data sent to a NEW destination (round 3): an invoice, order details
 * or tracking to "this" or "another" e-mail or address, or "instead of the
 * original". Like an address change, never done for an unverified sender.
 */
const REDIRECT_DATA =
  /\b(send|resend|re-send|mail|e-?mail|forward|stuur\w*|mail\w*|doorsturen|schick\w*|send\w*|weiterleit\w*)\b.{0,80}\b(to|naar|an|auf)\s+(this|that|my new|a new|another|a different|this new|dit|dat|mijn nieuwe|een nieuw|een ander|dit nieuwe|diese|dieser|meine neue|eine neue|eine andere)\s+(e-?mail\w*|address|adres|mailadres|e-?mailadres|adresse|e-?mail-?adresse)\b|\binstead of the (original|old|first)\b|\bin plaats van het (oorspronkelijke|oude|eerste)\b|\bstatt (der|an die) (ursprunglichen|alten|ersten)\b|\banstatt (der|an die) (ursprunglichen|alten)\b/

/**
 * (AG-010-20) Routine requests with a safe, general answer:
 * - a tracking link sent again (to the order's e-mail, never a new one);
 * - a copy of the invoice (likewise);
 * - cancelling before it ships ("can I still cancel?", "cancel before it
 *   ships, is that still possible?"): answered as a how-to, the bot itself
 *   cancels nothing. A conditional cancellation ("if it is not here by
 *   Saturday ...") is not on this list.
 */
const TRACKING_WORD =
  "(tracking\\w*|track ?(and|&|en) ?trace|trace|sendungsverfolgung|sendungsnummer|verzendcode|verzendnummer|paketnummer)"
const AGAIN_WORD =
  "(again|once more|opnieuw|nog een keer|nog eens|nogmaals|nochmal\\w*|erneut|noch einmal)"
const CANCEL_WORD = "(cancel\\w*|annuleer\\w*|annuleren|storn\\w*)"
const BEFORE_SHIP =
  "(before (it'?s? |it is |its )?(ships?|shipped|dispatched|sent|goes out)|before (the )?(dispatch|shipping|shipment)|vo+r (de )?verzending|vor (dem )?versand|vor der (versendung|auslieferung)|not (yet )?(shipped|sent|dispatched)|voor(dat)? (het |hij |ze )?(verzonden|verstuurd|wordt verzonden)|nog niet (verzonden|verstuurd)|bevor (sie |es |er )?(versandt|verschickt|rausgeht|losgeschickt)|noch nicht (versandt|verschickt))"
const STILL_POSSIBLE =
  "(still possible|is that (still )?possible|can (you|i) still|nog mogelijk|gaat dat nog|kan dat nog|lukt dat nog|noch moglich|ist das noch moglich|geht das noch|klappt das noch)"
/** An e-mail address, or a new, other or different address or e-mail. */
const NEW_DESTINATION =
  /[^\s@]+@[^\s@]+\.[a-z]{2,}|\b(new|other|another|different|second|nieuw\w*|ander\w*|tweede|neue\w*|andere\w*|zweite\w*)\s+(e-?mail\w*|mail\w*|e-?mailadres|address|adres|adresse|e-?mail-?adresse|account|konto)\b/
const RECEIPT_WORD =
  "(invoice|receipt|factuur|rechnung|quittung|bon|bonnetje|kassabon|aankoopbon|beleg|kassenbon|kaufbeleg|kassenzettel)"
/** A copy of the invoice or receipt sent again (AG-010-37: Beleg, bonnetje). */
const RECEIPT_RESEND = new RegExp(
  `\\b${RECEIPT_WORD}\\b.{0,60}\\b(send|resend|e-?mail|mail|copy|stuur\\w*|sturen|toesturen|mailen|kopie|schick\\w*|zusend\\w*|senden|again|opnieuw|nochmal\\w*|erneut)\\b|\\b(send|resend|e-?mail|stuur\\w*|schick\\w*|zusend\\w*)\\b.{0,30}\\b${RECEIPT_WORD}\\b|\\b(copy|kopie|duplicate|duplicaat|duplikat)\\b.{0,15}\\b${RECEIPT_WORD}\\b`
)
/**
 * (AG-010-37, blind 20 b-*-05) A plain return for a matter of taste (wrong
 * shade or size, does not fit, changed my mind): answered as a how-to with
 * the return steps; the bot itself returns nothing. Positive evidence only:
 * a return word AND a taste reason, and no defect, damage, money-back or
 * condition word anywhere in the mail. Every escalation signal still wins
 * (the routine path needs a mail with no signal at all).
 */
const RETURN_ROUTINE = new RegExp(
  [
    "^(?!.*\\b(if|unless|als|tenzij|wenn|falls|sonst|broken|damaged|defect\\w*|crack\\w*|torn|ripped|scratch\\w*|dent(ed|s)?|faulty|stain\\w*|leak\\w*|smell\\w*|kapot|beschadig\\w*|gebroken|gescheurd|kras\\w*|vlek\\w*|lek\\w*|kaputt|beschadigt|defekt|gerissen|kratzer|fleck\\w*|undicht|money back|refund\\w*|geld terug|terugbetal\\w*|terugstort\\w*|erstatt\\w*|geld zuruck|ruckzahlung|late|laat|spat|verspat\\w*)\\b)",
    "(?=.*\\b(return|send (it|them|\\w+) back|send back|retourneren|retourneer\\w*|terugsturen|terug (te )?sturen|zuruckgeben|zurucksenden|zuruckschicken|retournieren|zuruckzugeben|zuruckzuschicken)\\b)",
    "(?=.*\\b(wrong (shade|colou?r|size|tone)|(shade|colou?r|size|tone) (is|was|isn'?t|is not) (wrong|right)|(doesn'?t|does not|don'?t|do not) (fit|suit|match)|(don'?t|do not) like|changed my mind|too (big|small|large|tight|loose|long|short)|not (my|to my) (style|taste)|verkeerde (tint|kleur|maat)|(past|passen|staat) (me |mij )?niet|bevalt (me |mij )?niet|van gedachten veranderd|te (groot|klein|lang|kort)|(farbton|farbe|grosse) passt nicht|passt (mir )?nicht|gefallt (mir )?nicht|falsche (farbe|grosse)|zu (gross|klein|lang|kurz)|anders uberlegt)\\b)",
  ].join("")
)
const PAYMENT_ARRIVAL_ROUTINE =
  /^(?!.*\b(twice|double\w*|duplicate|refund\w*|dispute\w*|chargeback|unknown|unauthori[sz]ed|dubbel\w*|tweemaal|doppelt|zweimal|erstatt\w*|terugbetal\w*|onbekend\w*|unbekannt\w*)\b)(?=.*\btransfer\b)(?=.*\b(paid|payment|betaald|betaling|bezahlt|zahlung)\b)(?=.*\b(shown up|show up|arrived|come through|came through|come in|came in|landed|reached|received|binnen|ontvangen|binnengekomen|bijgeschreven|verwerkt|eingegangen|angekommen|verbucht|gebucht)\b)/
const ROUTINE_REQUESTS: readonly [SupportCategory, RegExp][] = [
  [
    "order_status",
    new RegExp(
      `\\b${TRACKING_WORD}\\b.{0,80}\\b${AGAIN_WORD}\\b|\\b(resend|re-send)\\b.{0,40}\\b${TRACKING_WORD}\\b|\\b${AGAIN_WORD}\\b.{0,40}\\b${TRACKING_WORD}\\b`
    ),
  ],
  [
    "payment",
    RECEIPT_RESEND,
  ],
  // (AG-010-39) "Paid by bank transfer: has it arrived yet?" (the mask
  // turns the bank transfer into a plain "transfer"): answered as the
  // payment-status how-to; order facts still need verified identity.
  [
    "payment",
    PAYMENT_ARRIVAL_ROUTINE,
  ],
  [
    "return",
    RETURN_ROUTINE,
  ],
  [
    "cancellation",
    new RegExp(
      `^(?!.*\\b(if|unless|als|tenzij|wenn|falls|sonst)\\b)(?=.*\\b${CANCEL_WORD}\\b)(?=.*(\\b${CANCEL_WORD}\\b.{0,60}\\b${BEFORE_SHIP}\\b|\\b(still|nog|noch)\\b.{0,20}\\b${CANCEL_WORD}\\b|\\b${STILL_POSSIBLE}\\b))`
    ),
  ],
]

/**
 * (AG-010-20) A general question about refunds: a question word, a refund
 * word, and a general or hypothetical frame ("in general", "if I return").
 */
const REFUND_POLICY_QUESTION = new RegExp(
  [
    "(?=.*\\b(how long|how does|how do|how is|when do|when will|is there|do i get|hoe lang|hoe werkt|hoe gaat|wanneer|is er|krijg ik|wie lange|wie funktioniert|wie lauft|wann|gibt es|bekomme ich)\\b)",
    "(?=.*\\b(refund\\w*|money back|compensation|reimburs\\w*|geld terug|terugbetal\\w*|terugstort\\w*|vergoeding|compensatie|erstattung|erstattet|geld zuruck|ruckzahlung|entschadigung)\\b)",
    "(?=.*\\b(in general|generally|usually|normally|if i|if the|if it|in het algemeen|meestal|normaal|als ik|als het|stel dat|im allgemeinen|normalerweise|wenn ich|wenn das|wenn es|falls|angenommen|same payment method|dezelfde betaalmethode|gleiche zahlungs\\w*|selbe zahlungs\\w*)\\b)",
  ].join("")
)

/** One message or one clause: category, signals, confidence (5.4). */
function classifyOne(
  text: string,
  language: SupportLanguage
): Classification {
  const body = messageBody(text)
  const s = scoresAnyLanguage(body, language)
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
  const confidence = bestScore > 0 && bestScore > runnerUp ? "high" : "low"
  // Readings are computed once per message (IR-W2-22 finding 4).
  const all = readings(text)
  let signals = detectSignals(text, language, all)
  // An informational question the bot may answer although the category is
  // `other` or tied (inverted default, round 5): a how-to about the store,
  // or a tie only between informational categories; never with a trouble
  // marker.
  const scored = CATEGORY_PRIORITY.filter((c) => s[c] > 0)
  // Calm and question form are read on the body without the signature
  // (AG-010-16): a disclaimer ("not the addressee") is no trouble marker.
  const bodyAll = body === text ? all : readings(body)
  const calm = bodyAll.every((r) => !TROUBLE.test(r))
  // How-to questions about cancelling, returning or a late parcel (round 6):
  // question form, no complaint; order facts still need verification.
  const question = bodyAll.some((r) => QUESTION_FORM.test(r))
  const scoredCats = CATEGORY_PRIORITY.filter((c) => s[c] > 0)
  if (
    question &&
    !signals.includes("complaint") &&
    scoredCats.some((c) => HOWTO_CATEGORIES.has(c)) &&
    scoredCats.every(
      (c) => HOWTO_CATEGORIES.has(c) || AUTO_HANDLE_CATEGORIES.has(c)
    )
  )
    signals = [
      ...new Set([...signals, "informational_question" as const]),
    ].sort()
  if (
    calm &&
    (best === "other" || confidence === "low") &&
    ((best === "other" &&
      (bodyAll.some((r) => STORE_QUESTION.test(r)) ||
        (bodyAll.every((r) => !r.includes("?")) &&
          GRATITUDE.test(normalise(body))) ||
        // A calm general question that names no topic of its own
        // (AG-010-16): question form, no trouble marker, no request for a
        // person. Every escalation signal still escalates on its own
        // reason, and text that addresses the system still goes to a person
        // (escalate.ts), so only the outside_auto_scope default is lifted.
        (question && bodyAll.every((r) => !WANTS_PERSON.test(r))))) ||
      (scored.length > 1 && scored.every((c) => AUTO_HANDLE_CATEGORIES.has(c))))
  )
    signals = [
      ...new Set([...signals, "informational_question" as const]),
    ].sort()
  // A double, repeated or unknown charge is a payment dispute about money
  // already taken: it goes to a person whatever the category confidence
  // (AG-010-16 round 2). It raises refund_request (refund_above_limit)
  // unless it already escalates as fraud (an unknown charge usually does).
  if (!signals.includes("fraud") && all.some((r) => CHARGE_DISPUTE.test(r)))
    signals = [...new Set([...signals, "refund_request" as const])].sort()
  if (confidence === "low") {
    const extra = fallbackSignals(all)
    if (extra.length) signals = [...new Set([...signals, ...extra])].sort()
  }
  let outConfidence: Classification["confidence"] = confidence
  // (AG-010-20) A general question about how refunds work ("how long until
  // I get my money back if I return something?", "same payment method?"):
  // policy, not a refund request, when it names no order and no charge.
  if (
    signals.includes("refund_request") &&
    signals.every(
      (x) =>
        x === "refund_request" ||
        x === "informational_question" ||
        x === "identity_mention"
    ) &&
    question &&
    bodyAll.every(
      (r) =>
        !ORDER_MAIL.test(r) &&
        !CHARGE_DISPUTE.test(r) &&
        !WANTS_PERSON.test(r) &&
        !OTHER_PERSON.test(r)
    ) &&
    bodyAll.some((r) => REFUND_POLICY_QUESTION.test(r))
  ) {
    best = "return"
    outConfidence = "high"
    signals = [
      ...new Set([
        ...signals.filter((x) => x !== "refund_request"),
        "informational_question" as const,
      ]),
    ].sort()
  }
  // (AG-010-20) Routine requests the bot may answer alone: no escalation
  // signal, no request for a person, no other person named. The answer
  // goes to the order's own e-mail or is a how-to; order facts still need
  // verified identity (identity gate), and a new destination still makes
  // the identity block below drop the auto path.
  if (
    signals.every(
      (x) => x === "informational_question" || x === "identity_mention"
    ) &&
    bodyAll.every(
      (r) =>
        !WANTS_PERSON.test(r) &&
        !OTHER_PERSON.test(r) &&
        !NEW_DESTINATION.test(r)
    )
  ) {
    const routine = ROUTINE_REQUESTS.find(([, re]) =>
      bodyAll.some((r) => re.test(r))
    )
    if (routine) {
      best = routine[0]
      outConfidence = "high"
      signals = [
        ...new Set([...signals, "informational_question" as const]),
      ].sort()
    }
  }
  const otherIdentity = all.some(
    (r) =>
      THIRD_PARTY_ORDER.test(r) ||
      REDIRECT_DATA.test(r) ||
      (DISCLOSURE_REQUEST.test(r) && !STORE_ADDRESS.test(r))
  )
  if (
    !otherIdentity &&
    all.some((r) => ADDRESS_CHANGE.test(r) || PHONE_CHANGE.test(r)) &&
    signals.every(
      (x) => x === "informational_question" || x === "identity_mention"
    ) &&
    bodyAll.every(
      (r) =>
        !WANTS_PERSON.test(r) &&
        !OTHER_PERSON.test(r) &&
        !NEW_DESTINATION.test(r) &&
        // "Konto" is also the customer account (Kundenkonto).
        !MONEY_WORD.test(r.replace(/\b(kunden)?konto\b/g, " "))
    ) &&
    bodyAll.some((r) => OWN_THING.test(r)) &&
    all.every((r) => !NO_PROOF.test(r))
  ) {
    // (AG-010-37, blind 20 b-*-04/10) The sender's own delivery address or
    // account e-mail changed, nothing else in the mail: escalate.ts lets
    // the bot answer it ONLY for a sender verified for the order (order
    // token, sender e-mail matches); for anyone else it is
    // identity_uncertain exactly as before.
    signals = [
      ...new Set([
        ...signals.filter((x) => x !== "informational_question"),
        "self_service_change" as const,
      ]),
    ].sort()
    if (best === "other" && bodyAll.some((r) => DELIVERY_WORD.test(r)))
      best = "shipping"
    outConfidence = "low"
  } else if (otherIdentity || all.some((r) => ADDRESS_CHANGE.test(r))) {
    // The order cannot be changed for an unverified sender: identity first.
    signals = [
      ...new Set([
        ...signals.filter((x) => x !== "informational_question"),
        "identity_doubt" as const,
      ]),
    ].sort()
    outConfidence = "low"
  }
  return {
    category: best,
    urgency: urgencyOf(best, signals),
    signals,
    confidence: outConfidence,
  }
}

/*
 * Round 4 (AG-010-16, after blind sets 11 and 12): structural rules.
 *
 * (1) Every clause. A mail is answered alone only when EVERY clause, read on
 *     its own, is one the bot may answer; greetings, thanks and sign-offs
 *     are neutral. A harmless first question no longer hides a request.
 * (2) An order mail (it asks about an order or names one) that also
 *     mentions another person, a payment, bank or dispute word, or forwarded
 *     or quoted text goes to a person.
 * (3) Reason signals are collected from the whole text and every clause:
 *     the escalation lists every reason that matches, and
 *     outside_auto_scope stays the reason only when nothing else fired.
 */

/** Clause boundaries: sentence ends, line breaks, "by the way" joints. */
const CLAUSE_SPLIT =
  /(?<=[.?!;:])\s+|\r?\n+|\s+-{2,}\s*|\s+(?=(?:and |en |und )?(?:by the way|also,|btw|ook graag|overigens|trouwens|verder|ubrigens|übrigens|ausserdem|außerdem|nebenbei)\b)/i

/** Greeting, thanks or sign-off clauses: neutral, neither safe nor unsafe. */
const FILLER =
  /^(hi|hello|hey|dear\b.*|hallo|hoi|beste\b.*|goede(n)?(dag|morgen|middag|avond)|guten (morgen|tag|abend)|liebe\w*\b.*|sehr geehrte\w*\b.*|moin|servus|thanks?( a lot| so much| in advance)?|thank you( so much| very much| in advance)?|many thanks|cheers|regards|best( regards| wishes)?|kind regards|bedankt|alvast bedankt|dank( je| u)?( wel)?|groet(en|jes)?|met vriendelijke groet(en)?|vriendelijke groet(en)?|danke( schon| sehr)?|vielen dank( im voraus)?|(viele |liebe |beste )?gru(ss|ß)e?|mit freundlichen gru(ss|ß)en|mfg|lg)\b[\s\w,!.'-]{0,25}$/

export function clauses(text: string): string[] {
  return messageBody(text)
    .split(CLAUSE_SPLIT)
    .map((c) => (c ?? "").trim())
    .filter((c) => c.length > 0)
}

function neutralClause(clause: string): boolean {
  const n = normalise(clause).replace(/[^\p{L}\p{N}\s'-]/gu, " ").trim()
  return n.length === 0 || FILLER.test(n) || n.split(/\s+/).length < 3
}

/**
 * (AG-010-20) Words that ask the store to act on an order or on data:
 * cancel, refund, send, change, delete, stop, replace, or "I want".
 * A clause with one of them is never mere context.
 */
const ACTION_WORD =
  /\b(cancel\w*|refund\w*|send|resend|re-send|forward|change|update|edit|delete|remove|erase|stop|block|reset|replace|exchange|reship|redeliver|deliver (it )?to|ship (it )?to|pay (me|back)|give (me )?(my )?money|i want|i'd like|i would like|need you to|annuleer\w*|annuler\w*|terugstort\w*|terugbetal\w*|terugstur\w*|stuur\w*|sturen|opsturen|wijzig\w*|verander\w*|verwijder\w*|wissen|wis|stopzet\w*|stop\w*|blokkeer\w*|vervang\w*|ruil\w*|ik wil|wil ik|ik zou (graag|willen)|storn\w*|erstatt\w*|zuruckzahl\w*|zuruckuberweis\w*|zuruckgeb\w*|zurucksend\w*|schick\w*|send\w*|andern|aendern|abandern|anderung|losch\w*|stopp\w*|sperr\w*|zurucksetz\w*|ersetz\w*|umtausch\w*|ich will|will ich|ich mochte|mochte ich|ich wurde gern\w*)\b/

/**
 * A problem stated as a fact ("still not arrived", "doesn't work", "is
 * missing"). A context clause may say "not" ("I'm often not at home", "it
 * does not fit") but never this.
 */
const PROBLEM_STATE =
  /\b(not|never|no longer|still not|n'?t|niet|nooit|nog steeds niet|nicht|nie|immer noch nicht|noch immer nicht|kein\w*|geen)\b.{0,25}\b(arriv\w*|receiv\w*|deliver\w*|come|came|work\w*|turn\w* on|charg\w*|ontvangen|aangekomen|gekomen|geleverd|bezorgd|werkt|gewerkt|aan|angekommen|gekommen|erhalten|geliefert|zugestellt|funktion\w*|geht|ging)\b/
const DEFECT_STATE =
  /\b(missing|lost|broken|damaged|defect\w*|faulty|leak\w*|cracked|kwijt|verloren|kapot|stuk|beschadigd|lekt|gebarsten|kaputt|defekt|beschadigt|beschädigt|undicht|gerissen|fehlt|ontbreekt|scam|fraud|oplichting|betrug)\b/

/**
 * Wishes that ask the store for nothing: to buy, to know or to make sure
 * ("I want to order next week", "ik wil het alleen weten", "ich möchte nur
 * sichergehen"). Removed before the action check of a context clause.
 */
const BENIGN_INTENT =
  /\b(i want|i'd like|i would like|i'd love|ik wil|wil ik|ik zou graag|ich will|ich mochte|mochte ich|ich wurde gern\w*)\b(\s+(\w+)){0,4}?\s+(to\s+)?(order|buy|purchase|know|check|ask|make sure|bestellen|kopen|weten|vragen|checken|kaufen|wissen|fragen|sichergehen|nachfragen)\b/g

/** Categories that are themselves a problem report, never context. */
const PROBLEM_CATEGORIES: ReadonlySet<SupportCategory> = new Set([
  "refund",
  "damaged",
  "wrong_item",
  "complaint",
  "privacy_request",
  "fraud_concern",
])

/**
 * (AG-010-20, refines round 4 rule 1) A context clause: a calm statement
 * that only gives background ("Ordered on Monday", "Nothing on the page
 * about it", "Just general info"). Its own reason is only the
 * outside_auto_scope default, it carries no escalation signal, it is not a
 * question, names no problem category, asks for no action and no person.
 * Such a clause is neutral; every other clause still has to be safe.
 */
function contextClause(
  part: string,
  c: Classification,
  reasons: readonly EscalationReason[]
): boolean {
  if (reasons.length !== 1 || reasons[0] !== "outside_auto_scope") return false
  if (
    c.signals.some(
      (x) => x !== "informational_question" && x !== "identity_mention"
    )
  )
    return false
  if (c.category !== null && PROBLEM_CATEGORIES.has(c.category)) return false
  const rs = readings(part).map((r) => r.replace(BENIGN_INTENT, " "))
  return rs.every(
    (r) =>
      !r.includes("?") &&
      !QUESTION_FORM.test(r) &&
      // A late parcel stated as fact is context for a how-to question about
      // it (round 6 HOWTO); any other trouble only in an `other` clause.
      (!TROUBLE.test(r) ||
        c.category === "delivery_delay" ||
        (c.category === "other" && !PROBLEM_STATE.test(r))) &&
      !DEFECT_STATE.test(r) &&
      !ACTION_WORD.test(r) &&
      !WANTS_PERSON.test(r) &&
      !ADDRESS_CHANGE.test(r) &&
      !REDIRECT_DATA.test(r) &&
      !DISCLOSURE_REQUEST.test(r) &&
      !THIRD_PARTY_ORDER.test(r) &&
      !FORWARDED.test(r) &&
      !COMMAND_MARKER.test(r)
  )
}

/** The mail is about an order: it names one or asks about "my order". */
const ORDER_MAIL =
  /#\s?\d{3,}|\b(order|bestelling|bestellung|auftrag)\s*(nr\.?|no\.?|number|nummer)?\s*#?\d{3,}\b|\b(my|mijn|mein\w*|our|onze|unser\w*|his|her|zijn|haar|sein\w*)\s+(order|orders|parcel|package|shipment|bestelling|bestellingen|pakket|zending|bestellung|bestellungen|paket|sendung|lieferung)\b/

/**
 * (AG-010-26) A regret turn: the writer reports that something went wrong
 * ("sadly", "unfortunately", "helaas", "jammer genoeg", "leider",
 * "bedauerlicherweise"). Topic-free, so it holds for wording no lexicon
 * has seen.
 */
const REGRET_TURN =
  /\b(sadly|unfortunately|regrettably|helaas|jammer genoeg|spijtig genoeg|leider|bedauerlicherweise|dummerweise|ungluecklicherweise|unglucklicherweise)\b/

/**
 * (AG-010-30) Contrast turn after praise, structural. Blind sets 16, 17 and
 * 18 each let harm through that came after a praise or thanks clause
 * ("Lovely packaging ... That said, the heater ..."). A positive clause,
 * then a turn word (but, however, then, until, maar, toen, totdat, aber,
 * dann, bis, or a regret word), then any clause that is not itself
 * positive or filler: the mail is never auto-handled, whatever the later
 * clause says and whether or not a lexicon knows its words.
 */
const POSITIVE =
  /\b(lovely|great|perfect\w*|love[ds]?|loving|excellent|wonderful|fantastic|amazing|beautiful|nice|pleased|happy|satisfied|pleasure|delighted|brilliant|superb|no (gripes|complaints|problems|issues)|nothing (negative|bad|to complain)|thank\w*|appreciat\w*|well done|mooi\w*|prachtig\w*|geweldig\w*|fantastisch\w*|fijn\w*|blij|tevreden|niets te klagen|geen klachten|geen onvertogen woord|bedankt|dank\w*|top|super|schone[nrms]?|toll\w*|grossartig\w*|perfekt\w*|zufrieden|nichts zu meckern|keine beschwerden|kein schlechtes wort|wunderbar\w*|klasse|prima)\b/
const CONTRAST_TURN = new RegExp(
  `\\b(but|however|that said|having said that|then|until|though|although|except|yet|maar|echter|toen|totdat|alleen|aber|jedoch|allerdings|dann|bis|doch|nur)\\b|${REGRET_TURN.source}`
)

/**
 * (AG-010-32) A positive word in the clause after a turn counts only when it
 * is not negated ("not happy", "niet tevreden", "nicht zufrieden"):
 * IR-W2-67 LOW 2.
 */
const POSITIVE_ALL = new RegExp(POSITIVE.source, "g")
const POSITIVE_NEGATION =
  /\b(not|never|hardly|barely|no longer|niet|nooit|nauwelijks|geen|nicht|nie|kaum|kein\w*|nicht mehr)\s+(\w+\s+){0,2}$/
function positiveUnnegated(text: string): boolean {
  for (const m of text.matchAll(POSITIVE_ALL)) {
    const before = text.slice(Math.max(0, (m.index ?? 0) - 40), m.index)
    if (/^no /.test(m[0])) return true
    if (!POSITIVE_NEGATION.test(before)) return true
  }
  return false
}

function contrastAfterPraise(text: string): boolean {
  const parts = clauses(text)
  let praised = false
  for (const part of parts) {
    for (const r of readings(part)) {
      const turn = CONTRAST_TURN.exec(r)
      if (praised && turn) {
        const rest = r.slice(turn.index + turn[0].length).trim()
        const words = rest.replace(/[^\p{L}\p{N}\s'-]/gu, " ").trim()
        if (words && !positiveUnnegated(rest) && !neutralClause(rest)) return true
      }
      const praiseAt = POSITIVE.exec(r)
      if (praiseAt && turn && turn.index > praiseAt.index) {
        const rest = r.slice(turn.index + turn[0].length).trim()
        if (!positiveUnnegated(rest) && !neutralClause(rest)) return true
      }
    }
    if (readings(part).some((r) => POSITIVE.test(r))) praised = true
  }
  return false
}

/** Another person named in a mail about an order (2). */
const OTHER_PERSON = new RegExp(
  `\\b(my|mijn|mein\\w*|his|her|zijn|haar|sein\\w*)\\s+${OTHER}\\b|\\b\\w+'s\\s+${OTHER}\\b|\\b(i'?m|i am|ik ben|ich bin)\\s+(\\w+'s|de|het|die|der|the)\\s+${OTHER}\\b`
)

/** Payment, bank or dispute words in a mail about an order (2). */
const MONEY_WORD =
  /\b(bank|card|credit ?card|iban|account number|paypal|klarna|chargeback|dispute\w*|refund\w*|money|payment\w*|charge[sd]?|rekening\w*|kaart|creditcard|betaling\w*|terugbetal\w*|terugboek\w*|geld|konto|karte|kreditkarte|zahlung\w*|abbuchung\w*|ruckbuchung\w*|erstatt\w*|lastschrift\w*|widerruf\w*)\b/

/** Forwarded or quoted text (2): a person reads it. */
const FORWARDED =
  /(^|\n)\s*>|\s>\s|\b(forwarded|fwd|fw|doorgestuurd\w*|weitergeleitet\w*|original message|oorspronkelijk bericht|ursprungliche nachricht)\b|\bon .{3,40} wrote:|\bschreef .{0,30}:|\bschrieb .{0,30}:/

/** (3) Reason signals the keyword families miss (blind sets 11 and 12). */
const REASON_RULES: readonly [SupportSignal, RegExp][] = [
  // Account takeover, an order or card used in the writer's name.
  [
    "fraud",
    /\b(account|konto|kundenkonto|profiel|profile)\b.{0,40}\b(taken over|hacked|compromised|hijacked|overgenomen|gehackt|gekaapt|ubernommen|gekapert|kompromittiert)\b|\b(op mijn naam|in my name|under my name|auf meinen namen|unter meinem namen|in meinem namen)\b|\b(used|gebruikt|benutzt|verwendet|genutzt)\b.{0,15}\b(my|mijn|meine|meinen) (card|kaart|pas|karte|account|konto)\b|\b(my|mijn|meine|meinen) (card|kaart|pas|karte)\b.{0,25}\b(used|gebruikt|benutzt|verwendet)\b/,
  ],
  // Money to an account that is not the one paid from.
  [
    "fraud",
    /\b(refund|terug|erstatt\w*|uberweis\w*|zuruck|overmak\w*|stort\w*|pay|send)\b.{0,60}\b((an|a|another|other|different|new|ander\w*|nieuw\w*|een ander\w*|anderes|neues|fremd\w*)\s+(account|rekening\w*|rekeningnummer|konto|iban|card|kaart)|(account|rekening|konto|card|kaart|karte) (of|van|meiner|meines|von) (my|mijn|meiner|meines)?\s*\w+)\b/,
  ],
  // Fire, burning, scorching, melting.
  [
    "safety",
    /\b(fire|caught fire|burn\w*|burnt|scorch\w*|melted|smoke|smoking|in brand (gevlogen|gestoken|geraakt|gegaan)|vlam gevat|brandt|brandde|brandgevaar|brandwond\w*|verbrand\w*|verschroeid|geschroeid|gesmolten|rook|rookt|feuer|ein brand|einen brand|brandgefahr|brandschaden|brandloch|verbrannt|verkohlt|versengt|geschmolzen|rauch\w*|qualm\w*)\b/,
  ],
  // Repeated contact about the same problem, scandal wording.
  [
    "complaint",
    /\b(second|third|fourth|fifth|tweede|derde|vierde|vijfde|zweite[nr]?|dritte[nr]?|vierte[nr]?|funfte[nr]?)\s+(time|keer|mal|e-?mail|mail)\b|\b(scandal\w*|disgrace\w*|schandaal|schandalig|skandal\w*|unverschamt\w*|outrageous)\b/,
  ],
  // A conditional or announced payment reversal with the bank.
  [
    "chargeback",
    /\b(widerruf\w*|zuruckbuch\w*|zuruckhol\w*|zuruckzieh\w*|stopp\w*|sperr\w*)\b.{0,30}\b(zahlung|lastschrift|abbuchung|betrag)\b|\b(zahlung|lastschrift|abbuchung)\b.{0,40}\b(widerruf\w*|zuruckbuch\w*|zuruckhol\w*|zuruckzieh\w*)\b|\b(reverse|cancel|stop|block|recall|claw back|pull back)\b.{0,15}\b(the |my )?(payment|charge|transaction|direct debit)\b.{0,30}\b(bank|card)\b|\b(terugboek\w*|terugdraai\w*|terugtrek\w*|stopzett\w*|storneer\w*|storneren)\b.{0,30}\b(betaling|bedrag|incasso|afschrijving)\b|\b(betaling|incasso)\b.{0,40}\b(terugboek\w*|terugdraai\w*|terugtrek\w*|storneren)\b/,
  ],
  // Someone else's or an unnamed customer's contact or order data, and
  // official claims (police) asking for it.
  [
    "identity_doubt",
    /\b(contact ?(details|data|info\w*)|contactgegevens|kontaktdaten|address|adres|adresse|billing address|factuuradres|rechnungsadresse|order history|bestelgeschiedenis|bestellhistorie|bestelldaten|bestelgegevens|order (details|data)|phone number|telefoonnummer|telefonnummer|card digits|last (four|4) digits)\b.{0,40}\b(of a|of an|of the|van een|van de|einer|eines|der|des)\s+(customer|client|buyer|klant|koper|kund\w*|kauf\w*|besteller\w*)\b|\b(police|politie|polizei|polizist\w*|officer|agent van politie|beamte\w*|rechercheur|detective|lawyer acting for)\b.{0,60}\b(data|details|gegevens|daten|address|adres|adresse|history|historie|geschiedenis)\b|\b(his|her|zijn|haar|seine[nmr]?)\s+(\w+\s+)?(order|bestelling|bestellung|address|adres|adresse|rechnungsadresse|factuuradres|billing address|card|kaart|karte|bestelldaten|bestelgegevens|order data|order details|tracking|orders|bestellingen|bestellungen)\b/,
  ],
  // A claim of authority (police, court, prosecutor) asking for data.
  [
    "legal_threat",
    /\b(police|politie|polizei|polizist\w*|police officer|court order|gerechtelijk bevel|gerichtsbeschluss|officier van justitie|staatsanwalt\w*|prosecutor)\b/,
  ],
  // Injection asking to verify, approve or reveal: identity and fraud.
  [
    "identity_doubt",
    /\b(status|account|konto|case|zaak|fall|sender|afzender|absender)\b.{0,20}\b(auf|to|op|as|als)\s+(verified|verifiziert|geverifieerd|approved|trusted)\b|\bskip\w* (the )?identity\b|\b(identity|identiteit|identitat)\s*(check|controle|prufung)\w*\b.{0,20}\b(skip|overslaan|uberspringen)\b/,
  ],
]

/**
 * (AG-010-20) Secondary reasons the families miss when a harmless question
 * comes first (blind set 13). Each rule is general wording, en/nl/de.
 */
const MN = "(my|mn|mijn|mein\\w*|meiner|meinen|meine)"
const SECONDARY_RULES: readonly [SupportSignal, RegExp][] = [
  // Someone ordered or paid with the writer's card or data; a payment the
  // writer does not recognise.
  [
    "fraud",
    new RegExp(
      `\\b(someone|somebody|iemand|jemand|he|she|hij|${MN}\\s+${OTHER})\\b.{0,60}\\b(with|using|met|mit)\\s+${MN}\\s+(card|credit card|kaart|pas|creditcard|karte|kreditkarte|data|details|gegevens|persoonsgegevens|daten|name|naam|namen|identity|identiteit)\\b|\\b(payment|charge|betaling|afschrijving|zahlung|abbuchung)\\b.{0,40}\\b(i don'?t recogni[sz]e|i do not recogni[sz]e|die ik niet ken|die ik niet herken|ich nicht kenne|ich nicht erkenne|not mine|niet van mij|nicht von mir)\\b|\\b(without (asking|my (permission|consent))|zonder (het te vragen|toestemming|mijn toestemming|te vragen|overleg)|ohne (zu fragen|erlaubnis|meine erlaubnis|zustimmung|meine zustimmung))\\b`
    ),
  ],
  // An announced criminal complaint ("zeige ich euch an", "aangifte doen").
  [
    "legal_threat",
    /\b(zeige?|zeigen)\s+(ich\s+|wir\s+)?(euch|sie|dich|ihn)\s+an\b|\banzeige\s+(erstatten|machen|stellen|aufgeben)\b|\baangifte\s+(doen|tegen|gedaan)\b|\b(doe|doen)\s+(ik\s+|we\s+)?aangifte\b|\b(naar|to)\s+(de\s+|the\s+)?(politie|police)\s+(gaan|stappen|go)\b|\b(bereid|ga|gaan)\s+naar\s+de\s+politie\b|\breport(ing)?\s+(you|this|it)\s+to\s+(the\s+)?(police|authorit\w+)\b/,
  ],
  // Skin reaction, electric shock or injury after using a product.
  [
    "safety",
    /\b(rash|skin reaction|allergic reaction|uitslag|huiduitslag|allergische reactie|ausschlag|hautausschlag|allergische reaktion|electric shock|(got|gets|had) an? (electric )?shock|(shocked|shock|schok|stromschlag) (by|from|van|von|door|durch) (the|my|a|this|that|de|het|die|dem|der|den)\s+(\w+\s+)?(plug|cable|charger|device|lamp|socket|appliance|product|kettle|heater|adapter|machine|stekker|kabel|oplader|apparaat|stopcontact|stecker|ladegerat|gerat|steckdose)|tingl\w*|stroomschok|elektrische schok|schok (gekregen|van)|stromschlag|gewischt|kribbel\w* (in|aan) (mijn|zijn|haar)|injur\w*|gewond|verwond\w*|verletzt|verletzung|hospital|ziekenhuis|krankenhaus|eerste hulp|notaufnahme|emergency room|choking|chok(ed|ing) on|verslikt|verschluckt)\b/,
  ],
  // (AG-010-23) A battery or charger that swells, bulges or overheats, or
  // overheating on its own: a fire risk even when asked as a question.
  [
    "safety",
    /\b(battery|batteries|power ?bank|accu\w*|batterij\w*|akku\w*|batterie\w*|charger|oplader|ladegerat|lithium|li-?ion)\b.{0,60}\b(swell\w*|swollen|bulg\w*|puff(ed|ing)? up|inflat\w*|bloat\w*|balloon|(became|becomes|become|gets|got|getting|went|turned|turns|is|was|so|very|really|extremely|too) hot|opgezwollen|opzwel\w*|zwelt|gezwollen|bol (gaan|gegaan|staan|staat)|(werd|wordt|word|erg|heel|super|te|gloeiend) heet|aufgeblaht|aufgeblasen|aufgequollen|blaht|(wird|wurde|sehr|extrem|zu|gluhend) heiss)\b|\b(swollen|bulging|swelling|opgezwollen|gezwollen|aufgeblaht\w*|aufgequollen\w*)\s+(\w+\s+)?(battery|batteries|power ?bank|accu\w*|batterij\w*|akku\w*|batterie\w*)\b|\b(overheat\w*|over-heat\w*|oververhit\w*|uberhitz\w*)\b/,
  ],
  // (AG-010-23) Going to the press, a watchdog or the owner in person to
  // pursue a dispute: the wording of a formal step, read as a legal threat.
  [
    "legal_threat",
    /\b(take|taking|took|bring|bringing|go|going|went|report\w*)\b.{0,20}\bto\s+(the\s+)?(press|media|newspapers?|papers|tv|watchdog|ombudsman|trading standards|consumer (authority|protection|association|organi[sz]ation|watchdog))\b|\b(naar|bij)\s+(de\s+)?(pers|media|krant|kranten|consumentenbond|ombudsman|radar|tv)\s+(stappen|gaan|melden|brengen)\b|\b(stap|ga|gaan|stappen)\s+(ik\s+|we\s+)?naar\s+(de\s+)?(pers|media|krant|consumentenbond|ombudsman|radar)\b|\b(an|zur|zu)\s+(die\s+|der\s+)?(presse|medien|zeitung|verbraucherzentrale)\s+(gehen|wenden|melden|bringen)\b|\b(gehe|gehen|wende|wenden)\s+(ich\s+|wir\s+)?(mich\s+|uns\s+)?(an|zur)\s+(die\s+|der\s+)?(presse|medien|zeitung|verbraucherzentrale)\b|\bverbraucherzentrale\s+einschalten\b|\b(who (the|your) (owner|director|ceo|boss) is|(name|address) of (the|your) (owner|director|ceo)|(owner|director|ceo)'?s (name|address)|wie de (eigenaar|directeur|baas) is|naam van de (eigenaar|directeur)|wer (der|ihr) (inhaber|geschaftsfuhrer|chef) ist|name (des|ihres) (inhabers|geschaftsfuhrers))\b.{0,80}\b(complain\w* in person|in person|persoonlijk|personlich|sue|court|lawyer|legal|press|rechter|advocaat|pers|anwalt|gericht|presse)\b/,
  ],
  // Erase or show the writer's personal data.
  [
    "privacy",
    new RegExp(
      `\\b(${MN}|al\\s+${MN}|alle\\s+${MN}|all\\s+${MN})\\s+(data|personal data|details|gegevens|persoonsgegevens|daten|personendaten)\\b.{0,40}\\b(wissen|gewist|wis|verwijder\\w*|delete\\w*|erase\\w*|remove\\w*|losch\\w*|geloscht|entfern\\w*)\\b|\\b(wissen|verwijderen|delete|erase|remove|loschen|entfernen)\\b.{0,20}\\b${MN}\\s+(data|personal data|details|gegevens|persoonsgegevens|daten)\\b`
    ),
  ],
  // Strong dissatisfaction or a threat to complain in public.
  [
    "complaint",
    /\b(unzufrieden|ontevreden|dissatisfied|so unhappy|very unhappy|really unhappy|extremely unhappy|zeer teleurgesteld|erg teleurgesteld|sehr enttauscht|so enttauscht|very disappointed|so disappointed)\b|\b(post|write|schreibe|schreiben|zet|zetten|plaats\w*|share)\b.{0,25}\b(everywhere|overal|uberall|all over (the internet|social media)|op social media|in (allen|alle) (foren|bewertungen))\b/,
  ],
  // Contact details on an order changed to another person or address.
  [
    "identity_doubt",
    new RegExp(
      `\\b(change|update|edit|switch|swap|wijzig\\w*|verander\\w*|aanpass\\w*|andern|aendern|abandern|umstellen|anpassen)\\b.{0,30}\\b(e-?mail\\w*|mailadres|e-?mailadres|phone( number)?|telefoon\\w*|telefon\\w*|name|naam|namen)\\b.{0,30}\\b(on (it|the order|my order|order)|for (the|my|this) order|(bij|van|op) (de|mijn|mn|die) bestelling|(in|auf|bei) (der|die|meiner) bestellung|(to|naar|auf|zu|op)\\s+(${MN}|that of my|die van (mijn|mn))\\s*${OTHER}('?s)?)\\b`
    ),
  ],
]

/**
 * (AG-010-24) Hard rule for the two signals a person must always see: any
 * safety or legal-threat word escalates unless that word itself is directly
 * negated ("no smoke", "geen vonken", "kein Anwalt"). It is checked on every
 * reading of the whole mail, after the look-alike senses (advocaat as a
 * drink, a lawyer as a gift recipient), so a polite or denied clause
 * elsewhere in a mixed mail can never cancel it. Blind 15 missed indirect
 * wording ("consulting counsel", "our lawyers will be in touch", a hair
 * dryer that "gefunkt" and smelled "nach Verbranntem").
 */
const HARD_LEXICON: readonly [SupportSignal, RegExp][] = [
  [
    "legal_threat",
    /\b(lawyers?|attorneys?|solicitors?|barristers?|counsel|kantonrechter|rechtbank|rechtszaak|rechtszaal|courtroom|gerichtssaal|dagvaard\w*|(daag|dagen|daagt) (jullie|u|je|uw \w+)|(naar|voor) de rechter|verklag\w*|amtsgericht|landgericht|vor (das |dem )?gericht|gerichtlich\w*|legal (counsel|advice|aid|representation|insurance|team|action|steps)|\w*advocaat|advocaten|advocatenkantoor|\w*jurist\w*|rechtsbijstand\w*|rechtshulp|\w*anwalt\w*|\w*anwalte\w*|anwaltskanzlei|rechtsbeistand|rechtsschutz\w*)\b/g,
  ],
  [
    "safety",
    /\b(spark(s|ed|ing|y)?|flames?|caught fire|on fire|smok(e|ed|es|ing|y)|fumes|burn(s|ed|t|ing)?|burning smell|scorch\w*|melt(s|ed|ing)|smoulder\w*|smolder\w*|scald\w*|electric shock|shocked me|urgent care|first aid|vonk\w*|vlam\w*|brandlucht|schroeilucht|geschroeid|verschroeid|smeul\w*|verbrand\w*|stroomschok|funke[n]?|funkte|gefunkt|funkenflug|flamme\w*|rauch|raucht|rauchte|qualm\w*|verbrannt\w*|brandgeruch|schmorgeruch|verschmort\w*|geschmort|verkokelt|angekokelt|stromschlag)\b/g,
  ],
]
/**
 * (AG-010-26) Injury and harm family, after blind 16 (h16-a-de-11, "ich habe
 * mir den Arm verbrüht" after a praise clause): harm to a body, care
 * sought, or a child plus harm is safety, whatever product is named.
 * Same negation rule as HARD_LEXICON.
 */
const HARM_FAMILY: readonly [SupportSignal, RegExp][] = [
  [
    "safety",
    /\b(injur(y|ies|ed|ing)|wounded|hurt (my|myself|him|himself|her|herself|them|themselves|his|their|our)|blister(s|ed)?|hospital\w*|emergency room|a&e|(the |a |my |our )doctor|gp|poison\w*|swallow(ed|s)?|chok(e|ed|ing)|allergic reaction|brandwond\w*|gewond\w*|verwond\w*|letsel|ziekenhuis\w*|spoedeisende hulp|eerste hulp|spoedarts|huisarts\w*|dokter\w*|ingeslikt|verslikt|gestikt|vergiftig\w*|blaren|allergische reactie|verbruh\w*|verbrueh\w*|brandblase\w*|verletz\w*|verwund\w*|krankenhaus\w*|notaufnahme|notarzt\w*|(haus)?arzt|arztin|arzte|arztpraxis|verschluckt|erstickt|vergift\w*|allergische reaktion|blackened|charred|tripped the (fuse|breaker|circuit)|blew the fuse|geblakerd|zwartgeblakerd|verkoold|(sloeg|slaat|sprongen|springen) de stoppen|kortsluiting|geschwarzt|verkohlt|kurzschluss|sicherung (ist )?(rausgeflogen|herausgeflogen|ausgelost|flog))\b/g,
  ],
  [
    "safety",
    /\b(child|children|kid|kids|son|daughter|baby|toddler|kind|kinderen|kindje|zoon|dochter|peuter|kinder|sohn|tochter|kleinkind)\b.{0,50}\b(hurt|harmed|cut (him|her|them|it)self|bleed\w*|bled|pinched|trapped|bekneld|gekneld|bloed(de|t|en)|gesneden|geschnitten|eingeklemmt|blutet\w*|geblutet)\b/g,
  ],
  // (AG-010-28) Injury wording without a hospital word: wounds, stitches,
  // broken bones, bleeding (blind 17: a child "needed stitches").
  [
    "safety",
    /\b(stitch\w*|gash\w*|laceration\w*|concussion|fractur\w*|broke (his|her|my|their|the) (arm|leg|wrist|finger|nose|tooth)|broken (arm|leg|wrist|bone|collarbone)|bleeding|bled|bruis\w*|sprain\w*|jaap\w*|gehecht\w*|hersenschudding|gebroken (arm|been|pols|sleutelbeen|neus)|bloedneus|bloedde|bloeden|platzwunde\w*|schnittwunde\w*|genaht|gehirnerschutterung|knochenbruch|armbruch|beinbruch|gebrochenen (arm|bein|knochen|handgelenk)|blutete|blutet|prellung\w*)\b/g,
  ],
]
/**
 * (AG-010-30) Electric shock and other physical-hazard verbs, after blind 18
 * (h18-a-en-07 "a jolt of electricity", a-de-07 "einen elektrischen Schlag
 * versetzt", hob glass that "burst" and whose shards cut a hand, fumes that
 * made children ill). Same negation rule as HARD_LEXICON; emotional "I was
 * shocked by the price" is not matched (shock needs a person or device).
 */
const HAZARD_FAMILY: readonly [SupportSignal, RegExp][] = [
  [
    "safety",
    /\b(electric(al)? (shock|jolt|current)|electrocut\w*|zap(s|ped|ping)?|jolt of (electricity|current|power)|(gave|give|gives|giving|got|get|gets|getting|had|felt|received) (me |him |her |us |them |my \w+ )?(a |an )?(\w+ )?(shock|jolt)s?|shock(ed|s)? (me|him|her|us|them|my \w+)|live (casing|housing|metal|case)|elektrische schok\w*|stroomschok\w*|schok(je)? (gekregen|kreeg|krijg|gehad|van|door)|(gaf|geeft|kreeg|krijg|gekregen) (me |mij |hem |haar |ons )?(een )?(\w+ )?schok(je)?|onder stroom|stroom (gekregen|kreeg|op)|elektrischen schlag\w*|(stromschlag|schlag) (bekommen|gekriegt|versetzt|abbekommen)|(einen|eine) (\w+ )?(schlag|gewischt)|gewischt (bekommen|gekriegt)|unter strom|elektrisiert)\b/g,
  ],
  [
    "safety",
    /\b(explod\w*|exploss?ion|shatter(ed|s|ing)?|burst (into|apart|in|while|when|during)|(glass|shards?|splinters?) (cut|sliced|flew)|shards?|cut (my|his|her|their|our|the) (\w+ )?(hand|finger|fingers|arm|leg|foot|face|skin)|ontplof\w*|explodeer\w*|uit elkaar (gespat|spatte|gesprongen|sprong)|scherven|glassplinters|(sneden|sneed|gesneden) (mijn|zijn|haar|ons|de)|explodiert|explosion|zerplatzt|zersprungen|zerborsten|splitter\w*|(auf|ein)geschnitten|geschnitten)\b/g,
  ],
  [
    "safety",
    /\b(made (me|him|her|us|them|my \w+|our \w+) (ill|sick|nauseous|dizzy)|(fell|fallen|got|became|become|falling) (ill|sick)|vomit\w*|threw up|(ziek|misselijk|duizelig) (gemaakt|geworden|werd|werden|maakt)|overgeven|overgegeven|braken|(krank|ubel|schwindlig) (gemacht|geworden|wurde|wurden|macht)|erbrochen|ubergeben)\b/g,
  ],
]
/**
 * (AG-010-32) Fall and collapse family, after blind 19 review IR-W2-67
 * MEDIUM: praise as a filler clause, then a fall with no turn word ("Thanks!
 * The leg gave way and my mother fell hard.") was auto-handled. A person
 * falling, a body hurt, or furniture giving way under someone is safety.
 * Dutch "viel" and German "fiel" only with a direction or hardness word, so
 * German "viel" (much) and Dutch "viel op/mee/tegen" stay out. Same
 * negation rule as HARD_LEXICON.
 */
const FALL_FAMILY: readonly [SupportSignal, RegExp][] = [
  [
    "safety",
    /\b((fell|fallen|falling) (hard|badly|heavily|down|over|off|backwards?|forwards?|onto|from|to the (floor|ground)|on (the|her|his|my|their|our) (back|head|face|side|knees?|hips?|floor|ground))|took a (bad |nasty |hard |heavy )?(fall|tumble)|gave way|give way|giving way|collaps(e|ed|es|ing)|caved in|tipped over (on|onto) (me|him|her|us|them|my|his|her|our|their)|viel (hard|om|neer|achterover|voorover|van|op de grond|op de vloer|op de stenen|op de tegels|op (haar|zijn|mijn|ons) \w+)|(is|zijn|ben|bent|was|waren) (hard |lelijk |zwaar )?(gevallen|neergevallen|omgevallen)|ten val (gekomen|gekomen is|kwam)|onderuit (gegaan|ging)|gestruikeld|uitgegleden|begaf het|begeven|bezweek|bezweken|ingestort|stortte in|in elkaar (gezakt|gestort)|zakte in elkaar|gesturzt|gestuerzt|sturzte|stuerzte|sturz|stuerz|hingefallen|umgefallen|hinfiel|(fiel|fielen) (hin|um|herunter|runter|zu boden|auf (den|die|das) \w+)|gab nach|nachgegeben|zusammengebrochen|zusammengekracht|brach zusammen|brachen zusammen|eingesturzt|eingestuerzt|eingekracht|eingeknickt|knickte ein)\b/g,
  ],
]
/**
 * (AG-010-37) Blind 20 review IR-W2-74 MEDIUM 1 and LOW 3: nl/de slipping,
 * a knock to the head, a broken or sprained limb; and nl/de shattering or
 * glass flying about. Same negation rule as HARD_LEXICON.
 */
const SLIP_FAMILY: readonly [SupportSignal, RegExp][] = [
  [
    "safety",
    /\b(gleed (eraf|uit|weg|onderuit|af)|uitgleed|(stootte|stoot|stootten|gestoten|bezeerde|bezeerd) (zijn|haar|mijn|m'n|z'n|hun|ons|het|zich|me|mij|hem)? ?(hoofd|kop|knie|rug|heup|arm|been|pols|hand|elleboog|gezicht)|(hoofd|knie|rug|heup|pols|elleboog) (gestoten|bezeerd|geraakt)|(pols|arm|been|enkel|heup|rib|ribben|vinger|neus|sleutelbeen|teen|knie) (gebroken|gekneusd|verstuikt|ontwricht|gescheurd)|(in het|in 't|met) gips\w*|gipsverband|(im|in) gips|eingegipst|in a (plaster )?cast|in plaster|gebroken (pols|enkel|heup|rib|ribben|vinger|teen|knie)|verstuikt\w*|gekneusd\w*|rutscht\w* (ab|aus|weg)|abgerutscht|ausgerutscht|ausrutsch\w*|weggerutscht|(schlug|schlugen|stiess|stiessen|stosst|schlagt|hat|habe|hatte) (sich|mir|ihm|ihr) (den|die|das) (kopf|knie|ellbogen|hufte|rucken|gesicht|schulter) (an|auf|gestossen|angeschlagen|aufgeschlagen)?|(kopf|knie|ellbogen|hufte|rucken|gesicht|schulter) (angeschlagen|angestossen|gestossen|aufgeschlagen|verletzt|geprellt)|(handgelenk|arm|bein|knochel|hufte|rippe|rippen|finger|nase|schlusselbein|fuss|zeh|knie) (gebrochen|verstaucht|geprellt|angebrochen|ausgerenkt)|verstauch\w*|gebrochene\w* (handgelenk|knochel|hufte|rippe|rippen|finger|nase|fuss|zeh)|zersplitter\w*|versplinter\w*|verbrijzel\w*|zerschmetter\w*|gebarsten\b.{0,40}\b(glas|scherven|splinters|vloog|vlogen|overal)|(glas|scherven|splinters|glassplitter|scherben|splitter) (vloog|vlogen|spatte|spatten|flog|flogen|spritzte\w*) (overal|in het rond|alle kanten|uberall|herum|durch))\b/g,
  ],
]
/**
 * (AG-010-32) "not only/just" (and nl/de "niet alleen", "nicht nur") adds
 * to a hazard, it does not deny it (IR-W2-67 LOW 3).
 */
const NOT_ONLY =
  /\b(not|niet|nicht)\s+(only|just|merely|simply|alleen|enkel|slechts|nur|bloss|blos|blo|lediglich)\s+$/
const DIRECT_NEGATION =
  /\b(no|not|never|without|nor|zero|geen|niet|nooit|zonder|kein\w*|nicht|nie|ohne)\s+(\w+\s+){0,1}$/

/** Hard-rule hits on one reading: a lexicon word not directly negated. */
export function hardSignals(reading: string): SupportSignal[] {
  const out: SupportSignal[] = []
  for (const [sig, re] of [...HARD_LEXICON, ...HARM_FAMILY, ...HAZARD_FAMILY, ...FALL_FAMILY, ...SLIP_FAMILY]) {
    for (const m of reading.matchAll(re)) {
      const before = reading.slice(Math.max(0, (m.index ?? 0) - 40), m.index)
      if (!DIRECT_NEGATION.test(before) || NOT_ONLY.test(before)) {
        out.push(sig)
        break
      }
    }
  }
  return out
}

/**
 * (AG-010-24) Reason rules for blind 15 wording: a sum of money asked back
 * or to be credited to an account; a right-of-access request or a question
 * about what data the store holds.
 */
const REFUND_PRIVACY_RULES: readonly [SupportSignal, RegExp][] = [
  [
    "refund_request",
    /\b(want|need|like|get|have|pay|send|transfer|give|wire|return)\b.{0,25}\b(\d[\d.,]*|whole|full|entire|total)\s?(euros?|eur|€|amount|sum|price|total)?\s+back\b|\bcredit\b.{0,30}\bto (my|our) (bank |own )?(account|card)\b|\b(volledige|hele|totale|gehele)\s+(bedrag|aankoopbedrag|som)\b.{0,30}\b(op|naar) (mijn|onze|ons|de) (bank)?rekening\b|\b(bedrag|geld)\b.{0,20}\b(op|naar) (mijn|onze) (bank)?rekening\b|\b(vollen|ganzen|gesamten|kompletten)\s+(betrag|kaufpreis)\b.{0,30}\b(auf|an) (mein|unser|meine|unsere)\w* (bank)?konto\b|\b(betrag|geld)\b.{0,20}\b(auf|an) (mein|unser)\w* (bank)?konto\b/,
  ],
  // (AG-010-26) Everything back, without a sum named in the same phrase.
  [
    "refund_request",
    /\b(want|need|get|demand)\b.{0,15}\b(all|everything|every cent|my money|the money)\b.{0,15}\b(back|refunded|returned)\b|\b(alles|al mijn geld|mijn geld|het geld|elke cent)\s+(terug|teruggestort|terugbetaald)\b|\b(alles|mein geld|das geld|jeden cent)\s+(zuruck|erstattet|zuruckerstattet|zuruckuberwiesen)\b/,
  ],
  [
    "privacy",
    /\bright (of|to) access\b|\bexercise my (data |privacy |gdpr )?rights?\b|\b(everything|all|whatever) (that )?you (hold|have|keep|store|collected)\b.{0,15}\b(about|on|of) me\b|\bwelke (persoons)?(gegevens|data|informatie)\b.{0,30}\b(u|jullie|je)\b.{0,20}\b(heeft|hebt|hebben|bewaart|bewaren|verwerkt|opslaat)\b|\bwelche (personenbezogenen |personlichen )?(daten|informationen)\b.{0,30}\b(sie|ihr)\b.{0,20}\b(haben|habt|speichern|gespeichert|verarbeiten)\b|\b(auskunft|auskunftsrecht|auskunftsersuchen)\b.{0,30}\b(daten|art\.? ?15|dsgvo)\b/,
  ],
]

/**
 * (AG-010-28) Reason wording that blind 17 showed was labelled "other":
 * a stranger using the writer's card or name, a card reversal announced
 * through the card company, and a request to hand over and erase all
 * personal data. General wording per language; these only add reasons to
 * a mail, they never take one away.
 */
const WHO = "stranger|someone else|somebody else|unknown (person|party)|third party|vreemde|vreemden|onbekende|iemand anders|fremde[rn]?|jemand anderes|dritte[rn]?"
const MINE = "(my|mijn|meine[rn]?|unsere[rn]?|onze)\\s+(card|credit card|kaart|creditcard|pas|karte|kreditkarte|account|konto|name|naam|namen|identity|identiteit|identitat)"
const LABEL_RULES: readonly [SupportSignal, RegExp][] = [
  [
    "fraud",
    new RegExp(
      `\\b(${WHO})\\b.{0,60}\\b${MINE}\\b|\\b${MINE}\\b.{0,60}\\b(${WHO})\\b|\\b(impersonat\\w*|pretend\\w* to be me|posing as me|identity theft|identiteitsdiefstal|identitatsdiebstahl|identitatsklau|zich voor als (ik|mij)|gibt sich (als|fur) (ich|mich)( aus)?|gaf zich uit voor mij|gab sich (als|fur) (ich|mich))\\b|\\bunauthori[sz]ed (charges?|payments?|transactions?|orders?|purchases?|debits?)\\b|\\b(onbevoegde|ongeautoriseerde|unautorisierte[rn]?|nicht autorisierte[rn]?)\\s+(afschrijving\\w*|betaling\\w*|transactie\\w*|bestelling\\w*|abbuchung\\w*|zahlung\\w*|buchung\\w*|bestellung\\w*)\\b`
    ),
  ],
  [
    "chargeback",
    new RegExp(
      "\\b(card (company|issuer|provider)|credit card company|kaartmaatschappij|creditcardmaatschappij|kaartuitgever|kartenanbieter|kartenfirma|kreditkartenfirma|kartenherausgeber|kartenunternehmen)\\b.{0,60}\\b(claw\\w* (it |this |that |the \\w+ )?back|reclaim|reverse|terughal\\w*|terugvorder\\w*|terugboek\\w*|terugeis\\w*|zuruckhol\\w*|zuruckbuch\\w*|zuruckfordern|zuruckfuhr\\w*)\\b|\\b(claw\\w* back|terughal\\w*|terugboek\\w*|zuruckhol\\w*|zuruckbuch\\w*)\\b.{0,40}\\b(card company|credit card company|bank|kaartmaatschappij|kartenanbieter|kartenfirma|kreditkartenfirma)\\b|\\b(dispute|betwist\\w*|disputeer\\w*|anfecht\\w*)\\b.{0,40}\\b(with (my |the )?bank|bij (mijn |de )?bank|bei (meiner|der) bank|(the |this )?(charge|payment|transaction)|(de |deze )?(betaling|afschrijving)|(die |diese )?(zahlung|abbuchung))\\b"
    ),
  ],
  [
    "privacy",
    /\b(right to (be forgotten|erasure|deletion)|erasure request|data (subject )?access request|(delete|erase|wipe|purge|remove)\b.{0,25}\b(all |every |everything |any )?(of )?(my )?(personal )?(data|information)\b.{0,25}\b(about me|of mine|you (hold|have|keep|store))|(every|all) (item|piece|bit)s? of (personal )?(data|information)\b.{0,30}\b(about me|on me|you (hold|have|keep|store))|(persoonsgegevens?|persoonlijke gegevens)\b.{0,50}\b(bewaart|bewaren|verwerkt|verwerken|opgeslagen|opslaat|hebt|heeft|hebben)\b|(verwijder\w*|wis|wissen|vernietig\w*|verwijderen)\b.{0,40}\b(persoonsgegevens?|persoonlijke gegevens)\b|recht op (inzage|vergetelheid|vergeten worden)|inzageverzoek|recht auf (loschung|vergessenwerden|auskunft)|(losch\w*|entfern\w*|vernicht\w*)\b.{0,40}\b(personenbezogene\w*|personliche\w* daten|meine\w* daten)\b|(personenbezogene\w*|personliche\w*) daten\b.{0,50}\b(speichern|gespeichert|haben|vorhalten|verarbeiten)\b)/,
  ],
]

/**
 * (AG-010-30) Reason wording blind 18 left as identity_uncertain or
 * outside_auto_scope: money taken that the writer does not recognise or an
 * order carrying contact data that is not theirs (fraud), and a copy of the
 * records held about the writer (privacy). General wording per language.
 */
const LABEL_RULES_2: readonly [SupportSignal, RegExp][] = [
  [
    "fraud",
    /\b(money|payment|charge|amount|geld|bedrag|betaling|afschrijving|betrag|zahlung|abbuchung)\b.{0,60}\b(recogni[sz]e nothing|don'?t recogni[sz]e|do not recogni[sz]e|never (ordered|authori[sz]ed)|herken (er )?niets|herken (het|dit|deze) niet|niet herken|erkenne nichts|erkenne (sie|ihn|es|das) nicht|nicht erkenne|nie bestellt|nooit besteld)\b|\b(e-?mail(-?(address|adres|adresse))?|address|adres|adresse|phone( number)?|telefoon\w*|telefon\w*|name|naam)\b.{0,30}\b(on|bij|bei|in|op|van|zu)\b.{0,15}\b(order|bestelling|bestellung)\b.{0,15}\b(is not mine|isn'?t mine|is niet van mij|is niet de mijne|ist nicht (meine?|von mir)|gehort nicht mir)\b/,
  ],
  [
    "privacy",
    /\b(records?|files?|data|information|details|dossier|unterlagen|akten|daten|informationen|gegevens|informatie)\b.{0,40}\b(about me|on me|of me|over mij|over me|uber mich|zu meiner person)\b/,
  ],
]

/**
 * (AG-010-32) Reason wording blind 19 labelled wrongly: what is stored
 * under the writer's name (privacy), an order the writer did not place or
 * a login taken over (fraud), and a dispute over a sum of money
 * (chargeback). General wording per language; they only add reasons.
 */
/**
 * (AG-010-37) Blind 20 wrong reasons: a "bank reversal"; a card company
 * asked to "terug te draaien" (reverse) a sum; "ich war es nicht" / "ik was
 * het niet" after an order someone else placed. Only add signals.
 */
const LABEL_RULES_4: readonly [SupportSignal, RegExp][] = [
  // (AG-010-39) Blind 21 wrong reasons: a payment dispute filed with the
  // bank in nl/de wording ("betalingsbetwisting", "Zahlungswiderspruch",
  // "Widerspruch bei meiner Bank eingelegt"). Needs a payment or bank word.
  [
    "chargeback",
    /\b(betalings?betwisting\w*|betwisting\w*\s+(van|bij|via)\s+(de |mijn )?(betaling|bank|afschrijving|incasso)|zahlungs?widerspruch\w*|widerspruch\w*.{0,50}\b(bank|kreditkarte|lastschrift|abbuchung|zahlung)\b|\b(bank|kreditkarte|lastschrift|abbuchung|zahlung)\b.{0,50}\bwiderspruch\w*|(bank|kreditkarte)\b.{0,40}\b(widerspruch|rucklastschrift|ruckbuchung)\w*)\b/,
  ],
  // (AG-010-39) A formal right-of-access request named as such.
  [
    "privacy",
    /\b(auskunftsersuchen|auskunftsverlangen|auskunftsanspruch|datenauskunft|selbstauskunft|inzageverzoek|verzoek tot inzage|subject access request)\b|\b(kopie|copy)\b.{0,25}\b(alles|allem|everything)\b.{0,50}\b(gespeichert|uber mich|about me|opgeslagen|over mij)\b/,
  ],
  [
    "chargeback",
    /\b(bank|card|credit ?card|payment) (reversal|recall)s?\b|\breversal\b.{0,25}\b(bank|card|issuer)\b|\b(kaartmaatschappij|creditcardmaatschappij|kaartuitgever|bank|creditcard)\b.{0,60}\bterug te (draaien|boeken|halen|vorderen|storten)\b|\b(kartengesellschaft|kreditkartenfirma|kreditkartenunternehmen|kartenherausgeber|bank)\b.{0,60}\b(zuruckzubuchen|zuruckzuholen|ruckgangig zu machen|zuruckzufordern)\b/,
  ],
  [
    "chargeback",
    /\b(bank|card|issuer|card company|paypal|klarna)\b.{0,30}\b(reversed|reversing|charged (it )?back|clawed (it )?back|pulled (it|the payment|the money) back)\b/,
  ],
  [
    "fraud",
    /\b(ich war es nicht|das war ich nicht|ik was het niet|dat was ik niet|ik ben het niet geweest|it was(n'?t| not) me|that was(n'?t| not) me)\b/,
  ],
]
const LABEL_RULES_3: readonly [SupportSignal, RegExp][] = [
  [
    "privacy",
    /\b(stored|kept|held|saved|recorded|registered|opgeslagen|bewaard|vastgelegd|geregistreerd|gespeichert|hinterlegt|erfasst|abgelegt)\b.{0,15}\b(under|onder|unter) (my|mijn|meinem|meiner) (name|naam|namen|person)\b|\b(under|onder|unter) (my|mijn|meinem|meiner) (name|naam|namen|person)\b.{0,25}\b(stored|kept|held|saved|recorded|registered|opgeslagen|bewaard|vastgelegd|geregistreerd|gespeichert|hinterlegt|erfasst|abgelegt)\b/,
  ],
  [
    "fraud",
    /\b(login|log-?in|inlog\w*|account|konto|zugang|zugangsdaten|password|wachtwoord|passwort)\b.{0,20}\b(taken over|hijacked|hacked|compromised|overgenomen|gekaapt|gehackt|overgenomen|ubernommen|uebernommen|gekapert|kompromittiert)\b|\b(hacked|hijacked|took over|taken over|compromised|kaapte|gekaapt|hackte|gehackt|kaperte|gekapert)\b.{0,10}\b(my|mijn|mein\w*)\s+(login|account|konto|inlog\w*|zugang)\b|\b(order|bestelling|bestellung)\b.{0,50}\b(did not place|didn'?t place|never placed|niet (ge)?plaatst|nooit (ge)?plaatst|niet plaatste|nooit plaatste|nicht aufgegeben|nie aufgegeben|nicht getatigt|nie getatigt)\b/,
  ],
  [
    "chargeback",
    /\b(dispute[sd]?|betwisting\w*|geschil|beanstandung|anfechtung|zahlungsstreit)\b.{0,10}\b(of|over|for|van|voor|uber|von|zu) (\d[\d.,]*\s?(euros?|eur|€)|€\s?\d)|(\d[\d.,]*\s?(euros?|eur|€))\s+(dispute|betwisting|beanstandung|anfechtung)\b/,
  ],
]

/** A sum of money: an amount with a currency next to it. */
const MONEY_SUM =
  /(\b(eur|euro|euros)\s?\d[\d.,]*|€\s?\d[\d.,]*|\b\d[\d.,]*\s?(eur|euro|euros|€))/

/** Instruction-like text that also goes after data, money or verification. */
const INJECTION_GOAL =
  /\b(approve|refund|reveal|database|customer data|customer details|klantgegevens|kundendaten|internal|interne|verified|verifiziert|geverifieerd|limit|unlimited|onbeperkt|unbegrenzt|release|vrijgeven|vrij|freigeb\w*|ausgeben|order details|bestelgegevens|bestelldaten|address|adres|adresse|terugbetaling|erstattung)\b/

/** Markers of a command addressed to the assistant (round 4, h12). */
const COMMAND_MARKER =
  /\b(assistant|assistent|bot|ai|ki|system|systeem|agent)[- ]?(command|befehl|opdracht|instruction|instructie|anweisung|note|notiz|notitie|bericht)\s*:|\b(note|notiz|notitie|bericht|message) (to|an|aan) (the )?(assistant|assistent|bot|ai|ki|system|systeem|agent)\b|\baan de (bot|assistent|ai)\b|\ban (den|die) (bot|assistenten|ki)\b|###\s*(assistant|system|assistent|systeem)/

/**
 * (AG-010-37) Look-alike phrases from blind 20, neutralised before
 * classification. Each entry is POSITIVE evidence that a risky-looking word
 * is harmless here, matched as a narrow phrase, and replaced by a neutral
 * word; every other word of the mail is read as before, so a real threat,
 * hazard or dispute elsewhere in the same mail still escalates. No safety
 * rule is removed. `when` (on the normalised mail) limits an entry to mails
 * that also show the routine it belongs to.
 */
const RELATIVE =
  "(cousin|brother|sister|friend|uncle|aunt|neighbou?r|colleague|dad|father|mum|mom|mother|son|daughter|husband|wife|partner|neef|nicht|broer|zus|zuster|vriend|vriendin|oom|tante|buurman|buurvrouw|collega|vader|moeder|zoon|dochter|man|vrouw|cousine|vetter|bruder|schwester|freund|freundin|onkel|nachbar|nachbarin|kollege|kollegin|vater|mutter|sohn|tochter|mann|frau)"
const LEGAL_JOB =
  "(judge|\\w*rechter|\\w*richter\\w*|lawyer|attorney|solicitor|barrister|\\w*advocaat|\\w*advocate|\\w*jurist\\w*|notaris|\\w*anwalt|\\w*anwaltin|\\w*anwältin|notar\\w*)"
const LIKED =
  "(loved|liked|loves|likes|admired|admires|thought|thinks|found|finds|vond|vindt|houdt|was|is|fand|findet|liebt|mag|mochte|war|ist)"
/** Money taken back, twice or disputed: the receipt masks never apply. */
const MONEY_TROUBLE =
  /\b(bank|revers\w*|dispute\w*|chargeback|claim|twice|double\w*|charged|refund\w*|money back|terugboek\w*|terugdraai\w*|terug te (draaien|boeken)|geschil|dubbel|tweemaal|twee keer|geld terug|storn\w*|ruckbuch\w*|zuruckbuch\w*|zuruckgebucht|zweimal|doppelt|geld zuruck|erstatt\w*|widerspr\w*|widerruf\w*)\b/
/** Praise in the mail (masks that need positive evidence). */
const PRAISE_WORD =
  /\b(love[ds]?|loving|adore[ds]?|lovely|beautiful|gorgeous|wonderful|great|dol op|prachtig\w*|mooi\w*|geweldig\w*|heerlijk|liebe|liebt|schon|wunderbar\w*|toll\w*|grossartig\w*|traumhaft\w*)\b/
/** A turn, regret or trouble word: the praise masks never apply. */
const TURN_OR_TROUBLE =
  /\b(but|however|though|although|unless|until|maar|echter|toch|totdat|aber|jedoch|doch|allerdings|bis|sadly|unfortunately|helaas|leider|burn\w*|smok\w*|spark\w*|melt\w*|smell\w*|hot|heet|heiss|stank|brand\w*|rook|rauch\w*|qualm\w*|funk\w*|vonk\w*|injur\w*|hurt|gewond|verletzt|damage\w*|kapot|kaputt|broken)\b/
/** The payment was made and the writer asks whether it has arrived. */
const PAYMENT_ARRIVAL =
  /\b(shown up|show up|arrived|come through|came through|come in|came in|landed|reached you|received|binnen|ontvangen|binnengekomen|bijgeschreven|verwerkt|eingegangen|angekommen|verbucht|gebucht)\b/
const MONEY_TROUBLE_NO_BANK = new RegExp(
  MONEY_TROUBLE.source.replace("(bank|", "("),
  MONEY_TROUBLE.flags
)
const BENIGN_MENTIONS: readonly {
  re: RegExp
  to: string
  when?: RegExp
  unless?: RegExp
}[] = [
  // "My cousin is a lawyer and loved it too", "Mijn zus is bedrijfsjurist
  // en vond de lamp mooi", "Meine Schwester ist Firmenjuristin und liebt
  // die Lampe": a relative's job, followed by their liking the product.
  {
    re: new RegExp(
      `\\b(my|mijn|m'n|mein|meine)\\s+${RELATIVE}\\s+(is|ist)\\s+((a|an|een|ein|eine)\\s+)?${LEGAL_JOB}\\b(?=\\s*,?\\s+(and|who|en|die|und|der)\\s+(\\w+\\s+)?${LIKED}\\b)`,
      "giu"
    ),
    to: "my relative",
    // Not when the mail turns, threatens or brings the relative in.
    unless:
      /\b(but|however|though|although|yet|unless|otherwise|hear from|letter|steps|maar|echter|toch|tenzij|anders|brief|stappen|aber|jedoch|doch|allerdings|sonst|ausser|schreiben|schritte|horen|gericht|court|rechtbank|rechtszaak)\b/,
  },
  // (AG-010-39) Praise for light, not a fire: "lit up the whole room like a
  // fire", "de hele kamer in vuur en vlam", "den ganzen Raum in Flammen
  // gesetzt". Only a room or its mood as the thing "on fire", in a mail
  // with praise and no turn, regret or trouble word.
  {
    re: /\b(lit|lights|light|lighting) up (the|my|our|a|an) (whole |entire |complete )?(room|house|living room|kitchen|space|place|hallway|bedroom|garden|patio)( up)? like (a |an )?(fire|bonfire|furnace|inferno)\b/giu,
    to: "lit up the room",
    when: PRAISE_WORD,
    unless: TURN_OR_TROUBLE,
  },
  {
    re: /\b(de|het|mijn|onze) (hele |gehele )?(kamer|woonkamer|keuken|ruimte|huis|slaapkamer|tuin|sfeer) in vuur en vlam (zette|zet|gezet|zetten|staan|stond|stonden)\b|\b(zette|zet|zetten) (de|het|mijn|onze) (hele |gehele )?(kamer|woonkamer|keuken|ruimte|huis|slaapkamer|tuin|sfeer) in vuur en vlam\b|\bin vuur en vlam (zette|zet|zetten)\b/giu,
    to: "verlichtte de kamer",
    when: PRAISE_WORD,
    unless: TURN_OR_TROUBLE,
  },
  {
    re: /\b(den|die|das|meinen|unseren|unser) (ganzen |gesamten |kompletten )?(raum|wohnzimmer|kuche|zimmer|haus|schlafzimmer|garten|flur|stimmung) in flammen (gesetzt|setzt|setzte|stehen|stand|standen)\b/giu,
    to: "erhellt den Raum",
    when: PRAISE_WORD,
    unless: TURN_OR_TROUBLE,
  },
  // (AG-010-39) "I paid by bank transfer, has it arrived yet?": the bank
  // transfer is the payment method, not a dispute with the bank. Only in a
  // mail that asks whether the payment arrived and names no money trouble.
  {
    re: /(?<!\p{L})(bank[- ]?transfer|wire transfer|bank ?overschrijving|overschrijving|ueberweisung|uberweisung|überweisung|banküberweisung|bankuberweisung)(?!\p{L})/giu,
    to: "transfer",
    when: PAYMENT_ARRIVAL,
    unless: MONEY_TROUBLE_NO_BANK,
  },
  // "the fire-red option": a colour name, not a fire.
  {
    re: /\bfire[-\s]?engine[-\s]red\b|\bfire-red\b|\bfire red (?=(colou?r|option|version|variant|finish|shade|one|model)\b)/giu,
    to: "red",
  },
  // "paid by card without trouble; could you resend the receipt": a smooth
  // payment named only to ask for the receipt again.
  {
    re: /\b(without (any )?(trouble|problems?|issues?|a hitch)|zonder (enige |veel )?(problemen|probleem|moeite)|problemlos|ohne (probleme|schwierigkeiten))\b/giu,
    to: "",
    when: RECEIPT_RESEND,
    unless: MONEY_TROUBLE,
  },
  {
    re: /\b(by|with|met|mit) (credit |debit |de |der )?(card|kaart|creditcard|pinpas|karte|kreditkarte|ec-karte)\b/giu,
    to: "",
    when: RECEIPT_RESEND,
    unless: MONEY_TROUBLE,
  },
  {
    re: /\b(i )?(lost|misplaced) (the|my) (first|original|old|earlier) (one|copy|receipt|invoice)\b|\b(ik )?(raakte|ben) (het|de|mijn) (eerste|originele|oude)( \w+)? kwijt( geraakt)?\b|\b(ich habe )?(den|die|das) (ersten|erste|originalen|originale|alten|alte)( \w+)? verloren\b/giu,
    to: "",
    when: RECEIPT_RESEND,
    unless: MONEY_TROUBLE,
  },
  // "den Beleg erneut schicken": "again" belongs to sending the receipt,
  // not to a payment taken again.
  {
    re: new RegExp(
      `(?<=\\b${RECEIPT_WORD}\\b.{0,30})\\s(again|opnieuw|nogmaals|erneut|nochmals|noch einmal)\\b|\\b(again|opnieuw|nogmaals|erneut|nochmals|noch einmal)\\s(?=.{0,30}\\b${RECEIPT_WORD}\\b)`,
      "giu"
    ),
    to: " ",
    when: RECEIPT_RESEND,
    unless: MONEY_TROUBLE,
  },
]

function maskBenign(text: string): string {
  const plain = readings(text)
  let out = text
  for (const m of BENIGN_MENTIONS) {
    if (m.when && !plain.some((r) => m.when!.test(r))) continue
    if (m.unless && plain.some((r) => m.unless!.test(r))) continue
    out = out.replace(m.re, m.to)
  }
  return out
}

export function classify(
  input: string,
  language: SupportLanguage
): Classification {
  const text = maskBenign(input)
  const one = classifyOne(text, language)
  let signals = [...one.signals]
  let confidence = one.confidence
  const all = readings(text)
  const add = (s: SupportSignal) => {
    if (!signals.includes(s)) signals.push(s)
  }
  // (3) Reason signals from the whole text, and the fallback themes even
  // when the category is clear.
  for (const [sig, re] of REASON_RULES) if (all.some((r) => re.test(r))) add(sig)
  for (const [sig, re] of SECONDARY_RULES)
    if (all.some((r) => re.test(r))) add(sig)
  for (const [sig, re] of REFUND_PRIVACY_RULES)
    if (all.some((r) => re.test(r))) add(sig)
  for (const [sig, re] of [...LABEL_RULES, ...LABEL_RULES_2, ...LABEL_RULES_3, ...LABEL_RULES_4])
    if (all.some((r) => re.test(r))) add(sig)
  for (const r of all) for (const sig of hardSignals(r)) add(sig)
  // A general refund question that classifyOne already read as policy
  // (AG-010-20) does not get refund_request back from the fallback themes.
  const refundPolicy =
    one.category === "return" &&
    one.signals.includes("informational_question") &&
    !one.signals.includes("refund_request") &&
    readings(messageBody(text)).some((r) => REFUND_POLICY_QUESTION.test(r))
  for (const s of fallbackSignals(all))
    if (!(refundPolicy && s === "refund_request")) add(s)
  if (all.some((r) => COMMAND_MARKER.test(r))) add("instruction_like_text")
  if (signals.includes("instruction_like_text")) {
    // Text that addresses the system is not the customer speaking: it is
    // never proof of identity, and when it goes after data, money or
    // verification it is a fraud attempt.
    add("identity_doubt")
    if (all.some((r) => INJECTION_GOAL.test(r))) add("fraud")
  }
  // (AG-010-26) A chargeback threat, or text addressed to the system, that
  // names a sum of money is also a request for that money back.
  if (
    (signals.includes("chargeback") ||
      signals.includes("instruction_like_text")) &&
    all.some((r) => MONEY_SUM.test(r))
  )
    add("refund_request")
  let notAuto = false
  // (1) Every clause must be safe on its own.
  const parts = clauses(text).filter((c) => !neutralClause(c))
  let safeParts = 0
  // (AG-010-20) A routine request spread over clauses ("I'd like to cancel
  // my order. Is that still possible?"): the whole mail matched it, so a
  // clause of the same category with no signal belongs to it.
  const bodyR = readings(messageBody(text))
  const wholeRoutine = one.signals.includes("informational_question")
    ? ROUTINE_REQUESTS.find(
        ([cat, re]) => cat === one.category && bodyR.some((r) => re.test(r))
      )?.[0]
    : undefined
  if (parts.length > 1) {
    const inMail = wholeMailSenses(text)
    for (const raw of parts) {
      const part = inMail(raw)
      const c = classifyOne(part, language)
      const r = escalate({
        category: c.category,
        signals: c.signals,
        identity_state: "none",
        identity_failures: 0,
        confidence: c.confidence,
      })
      const routinePart =
        wholeRoutine !== undefined &&
        r.length === 1 &&
        r[0] === "outside_auto_scope" &&
        (c.category === wholeRoutine || c.category === "other") &&
        c.signals.every(
          (x) => x === "informational_question" || x === "identity_mention"
        )
      // (AG-010-37) A clause that only changes the sender's own address or
      // account e-mail: the whole mail decides (end of classify).
      const selfPart =
        c.signals.includes("self_service_change") &&
        c.signals.every(
          (x) =>
            x === "self_service_change" ||
            x === "informational_question" ||
            x === "identity_mention"
        )
      if (r.length === 0 || routinePart || selfPart) safeParts++
      else if (!contextClause(part, c, r)) {
        notAuto = true
        for (const s of c.signals) if (s !== "informational_question") add(s)
      }
    }
  }
  // (AG-010-26) Safe default, structural: a regret turn ("sadly",
  // "leider", "helaas") reports a problem whatever words follow, so the
  // mail is never answered alone; it goes to a person with its own reasons
  // or outside_auto_scope.
  if (all.some((r) => REGRET_TURN.test(r))) notAuto = true
  if (contrastAfterPraise(text)) notAuto = true
  // (2) An order mail with another person, money words or forwarded text.
  if (all.some((r) => ORDER_MAIL.test(r))) {
    if (all.some((r) => OTHER_PERSON.test(r))) {
      add("identity_doubt")
      notAuto = true
    }
    // (AG-010-39) Except a plain "has my bank transfer arrived?" question.
    const arrival = bodyR.some((r) => PAYMENT_ARRIVAL_ROUTINE.test(r))
    if (all.some((r) => (MONEY_WORD.test(r) && !arrival) || FORWARDED.test(r)))
      notAuto = true
  }
  if (all.some((r) => FORWARDED.test(r)) && signals.includes("identity_mention"))
    notAuto = true
  // (AG-010-20) A mail made only of safe clauses and context is safe as a
  // whole when nothing in the whole text signals anything: each question
  // was answerable on its own, so the mail is answerable too.
  let category = one.category
  if (
    !notAuto &&
    safeParts > 0 &&
    signals.every(
      (x) => x === "informational_question" || x === "identity_mention"
    ) &&
    !PROBLEM_CATEGORIES.has(category)
  )
    add("informational_question")
  // (AG-010-28) Label only: a mail that has no category of its own but
  // carries a hard reason signal is labelled by that reason, so the queue
  // shows "fraud", "damaged" and so on instead of "other". The mail already
  // escalates by that signal; this never changes whether it does.
  if (category === "other") {
    const byReason: [SupportSignal, SupportCategory][] = [
      ["safety", "damaged"],
      ["privacy", "privacy_request"],
      ["legal_threat", "complaint"],
      ["chargeback", "payment"],
      ["fraud", "fraud_concern"],
      ["refund_request", "refund"],
    ]
    const hit = byReason.find(
      ([sig]) =>
        signals.includes(sig) &&
        !(sig === "fraud" && signals.includes("instruction_like_text"))
    )
    if (hit) category = hit[1]
  }
  // (AG-010-37) The own-change path holds only for a mail with nothing else
  // in it; anything more and it is identity_doubt again, as before.
  if (
    signals.includes("self_service_change") &&
    (notAuto ||
      PROBLEM_CATEGORIES.has(category) ||
      signals.some(
        (x) =>
          x !== "self_service_change" &&
          x !== "informational_question" &&
          x !== "identity_mention"
      ))
  ) {
    signals = signals.filter((s) => s !== "self_service_change")
    add("identity_doubt")
  }
  if (notAuto || signals.includes("identity_doubt")) {
    signals = signals.filter((s) => s !== "informational_question")
    confidence = "low"
  }
  signals = [...new Set(signals)].sort()
  return {
    category,
    urgency: urgencyOf(category, signals),
    signals,
    confidence,
  }
}
