/**
 * Text screening for `content.clean_text`: HTML, contact details and links.
 * Input is prepared text (`prepareText`: capped, invisible characters removed,
 * NFC). Every step is linear in the text. Strings that cannot be decided are
 * flagged: an admin can reword a text, a missed phone number gets published.
 * The corpus in `__tests__/corpus.unit.spec.ts` guards every change here.
 */

// --- HTML ------------------------------------------------------------------

/** Elements flagged even when the tag is never closed ("<img src=x"). */
const HTML_ELEMENTS =
  "a|abbr|address|applet|area|article|aside|audio|b|base|bdi|bdo|big|blink|blockquote|body|br|button|canvas|caption|center|cite|code|col|colgroup|data|datalist|dd|del|details|dfn|dialog|dir|div|dl|dt|em|embed|fieldset|figcaption|figure|font|footer|form|frame|frameset|h[1-6]|head|header|hgroup|hr|html|i|iframe|img|input|ins|kbd|keygen|label|legend|li|link|main|map|mark|marquee|math|menu|meta|meter|nav|nobr|noframes|noscript|object|ol|optgroup|option|output|p|param|picture|plaintext|pre|progress|q|rp|rt|ruby|s|samp|script|search|section|select|slot|small|source|span|strike|strong|style|sub|summary|sup|svg|table|tbody|td|template|textarea|tfoot|th|thead|time|title|tr|track|tt|u|ul|var|video|wbr|xmp"

const HTML: readonly RegExp[] = [
  // Comment, doctype, processing instruction, closing tag.
  /<[!?]|<\/[a-z]/i,
  // Any element name with its closing bracket.
  /<[a-z][^<>]*>/i,
  // A real element, closed or not; "<kg" and "<dann" are comparisons.
  new RegExp(`<(?:${HTML_ELEMENTS})(?![\\p{L}\\p{N}-])`, "iu"),
  // An unknown element that carries an attribute ("<x onclick=").
  /<[a-z][^\s<>/=]*[\s/]+[^\s<>/=]+\s*=/i,
]

// --- Email -----------------------------------------------------------------

/** Domain part after `@`: label, then one or more `.label`. */
const EMAIL_DOMAIN = /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/u
const EMAIL_LOCAL_CHAR = /[\p{L}\p{N}._%+-]/u
/** "info [at] beispiel", "info(at)beispiel". */
const EMAIL_SPELLED = /[\p{L}\p{N}._%+-]\s?[[({]\s?at\s?[\])}]\s?[\p{L}\p{N}]/iu

function hasEmail(text: string): boolean {
  if (EMAIL_SPELLED.test(text)) return true
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at === 0 || !EMAIL_LOCAL_CHAR.test(text[at - 1])) continue
    if (EMAIL_DOMAIN.test(text.slice(at + 1, at + 257))) return true
  }
  return false
}

// --- Links -----------------------------------------------------------------

const URL_MARKER = /:\/\/|(?<![\p{L}\p{N}])(?:www\.|mailto:|javascript:)/iu

/**
 * Real link endings: the country endings plus the generic and city endings a
 * Dutch or German shop text can carry. `.nr` (Nauru) is left out because
 * "Art.nr" and "Best.nr" are everyday abbreviations.
 */
export const LINK_ENDINGS: ReadonlySet<string> = new Set(
  // Countries and territories.
  (
    "ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh " +
    "bi bj bm bn bo br bs bt bw by bz ca cc cd cf cg ch ci ck cl cm cn co cr " +
    "cu cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm fo " +
    "fr ga gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht " +
    "hu id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw " +
    "ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mg mh mk ml mm mn mo " +
    "mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nu nz om pa " +
    "pe pf pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se " +
    "sg sh si sk sl sm sn so sr ss st su sv sx sy sz tc td tf tg th tj tk tl " +
    "tm tn to tr tt tv tw tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye " +
    "yt za zm zw " +
    // Generic.
    "com net org info biz name pro mobi tel asia shop store online site app " +
    "dev xyz link blog cloud website web space tech digital email contact " +
    "social media news group team company agency studio page live life world " +
    "today club top vip icu click ink art design style fashion boutique " +
    "market shopping sale deals discount gift gifts gmbh kaufen haus jetzt " +
    // Cities and regions.
    "berlin hamburg koeln cologne bayern nrw ruhr saarland wien tirol swiss " +
    "amsterdam frl gent brussels vlaanderen london paris"
  ).split(" ")
)

/**
 * Endings that are also a word starting a sentence. Written with a capital
 * after a full stop ("keramiek.De mok", "materiaal.Info over") they are a
 * missing space, unless a path follows.
 */
const SENTENCE_STARTS: ReadonlySet<string> = new Set(
  (
    "al als am as at be by de do er es im in is it je la me my na no nu om " +
    "re so to us art design haus info jetzt live online style today"
  ).split(" ")
)

/** "300.ml", "5.kg" and "p.st." are quantities, not links. */
const UNIT_ENDINGS: ReadonlySet<string> = new Set([
  "cl",
  "cm",
  "gr",
  "kg",
  "km",
  "mg",
  "ml",
  "mm",
  "st",
])
const QUANTITY = /^(?:\d.*|p|per)$/iu

const HOST_RUN = /[\p{L}\p{N}\p{M}.-]+/gu
const TITLE_CASE = /^[A-Z][a-z]+$/

function hasBareDomain(text: string): boolean {
  for (const m of text.matchAll(HOST_RUN)) {
    const start = m.index
    // The domain of an email address is reported as an email only.
    if (text[start - 1] === "@" && EMAIL_LOCAL_CHAR.test(text[start - 2] ?? ""))
      continue
    const labels = m[0].split(".")
    const next = text.slice(start + m[0].length, start + m[0].length + 8)
    for (let k = 1; k < labels.length; k++) {
      const name = labels[k - 1]
      // "beispiel.de-Angebot" holds the link "beispiel.de".
      const ending = labels[k].split("-", 1)[0]
      const tld = ending.toLowerCase()
      if (!/[\p{L}\p{N}]/u.test(name) || !LINK_ENDINGS.has(tld)) continue
      if (UNIT_ENDINGS.has(tld) && QUANTITY.test(name)) continue
      const last = k === labels.length - 1
      if (!(last && /^\/[\p{L}\p{N}]/u.test(next))) {
        if (TITLE_CASE.test(ending) && SENTENCE_STARTS.has(tld)) continue
        // "Keramik.im Set": German "im" before a word.
        if (tld === "im" && last && /^\s+\p{L}/u.test(next)) continue
      }
      return true
    }
  }
  return false
}

// --- Phone numbers ---------------------------------------------------------

const PHONE_MIN_DIGITS = 9
const PHONE_MAX_DIGITS = 15

/** What may stand between two digit groups of one number, in any amount. */
const GROUP_GAP = /^[\s\p{Pd}−./()[\]_·•]+$/u
/** A `+` right before the first group: "+49", "+ 49", "+(49)". */
const PLUS = /[+＋][\s(]{0,2}$/

/** Identifier labels: one unbroken number right after one is not a phone. */
const ID_LABEL = new RegExp(
  "(?<!\\p{L})(?:" +
    "(?:artikel|art|bestell|best|modell?|produkt|product|serien?)\\.?[\\s-]{0,3}(?:nummer|nr)" +
    "|(?:ean|gtin|upc|isbn)(?:[\\s-]?(?:8|10|12|13|14))?(?:[\\s-]?(?:code|nummer|nr))?" +
    "|sku|mpn" +
    ")\\.?\\s{0,3}[:#]?\\s{0,3}$",
  "iu"
)
/** Size and grit labels: a rising list of short numbers may follow. */
const LIST_LABEL =
  /(?<!\p{L})(?:\p{L}{0,20}gr(?:ö|oe)(?:ß|ss)en?|gr\.|\p{L}{0,20}(?:maat|maten)|\p{L}{0,20}körnung(?:en)?|korrel(?:grootte)?)\s{0,3}:?\s{0,3}$/iu
/** The text, or a part of a variant title ("Blau / 00 50 56"), starts here. */
const PART_START = /(?:^|\p{L}\s{0,3}\/)\s{0,3}$/u
const LABEL_WINDOW = 40

const D = "(?:0?[1-9]|[12]\\d|3[01])"
const M = "(?:0?[1-9]|1[0-2])"
const Y = "(?:19|20)\\d{2}"
const FULL_DATE = `${D}[./-]${M}[./-]${Y}`
const ISO_DATE = `${Y}-${M}-${D}`
const TO = "\\s{0,3}(?:\\p{Pd}|/)\\s{0,3}"
/**
 * Dates and date ranges with a plausible day, month and year. A further digit
 * group glued to the date, or four digits after a space, make it a number
 * again ("06.12.2034 5678").
 */
const DATES = new RegExp(
  "(?<!\\d[./-]?)(?:" +
    [
      `${FULL_DATE}${TO}${FULL_DATE}`,
      `${FULL_DATE}${TO}${D}\\.${M}\\.`,
      `${D}\\.(?:${M}\\.)?${TO}${FULL_DATE}`,
      `${D}\\.${M}\\.\\d{2}${TO}${D}\\.${M}\\.\\d{2}`,
      `${ISO_DATE}${TO}${ISO_DATE}`,
      `${M}[./]${Y}${TO}${M}[./]${Y}`,
      FULL_DATE,
      ISO_DATE,
    ].join("|") +
    ")(?![./-]?\\d|\\s+\\d{4})",
  "gu"
)

type Group = {
  start: number
  end: number
  text: string
  /** Part of a date. */
  date: boolean
}

function digitGroups(text: string): Group[] {
  const dates = [...text.matchAll(DATES)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }))
  let d = 0
  return [...text.matchAll(/\d+/g)].map((m) => {
    const start = m.index
    while (d < dates.length && dates[d].end <= start) d++
    return {
      start,
      end: start + m[0].length,
      text: m[0],
      date: d < dates.length && dates[d].start <= start,
    }
  })
}

/**
 * Index of the last group of a size or grit list that starts at `i`: numbers
 * of up to three digits that rise and at most double ("00 50 56 62 68",
 * "080 120 180 240"). Phone numbers rarely do ("06 12 34 56 78").
 */
function listEnd(text: string, groups: readonly Group[], i: number): number {
  let j = i
  if (groups[i].text.length > 3) return i
  while (j + 1 < groups.length) {
    const a = Number(groups[j].text)
    const b = Number(groups[j + 1].text)
    if (groups[j + 1].text.length > 3 || b < a) break
    if (a > 3 && b > 2 * a) break
    if (!GROUP_GAP.test(text.slice(groups[j].end, groups[j + 1].start))) break
    j++
  }
  return j
}

/**
 * A phone number is a chain of digit groups that starts with `+` or `0` and
 * has 9 to 15 digits. After `+`, `(0)` or an area code of three digits, one-digit
 * groups are fine ("+31 6 12345678"); otherwise they need a long group next
 * to them, so size ranges ("0-3 3-6 6-9 9-12") pass. Dates, rising size lists
 * (after a size label or as the whole option value) and one unbroken number after an identifier label pass.
 */
function hasPhone(text: string): boolean {
  const groups = digitGroups(text)
  for (let i = 0; i < groups.length; i++) {
    const first = groups[i]
    const before = text.slice(
      Math.max(0, first.start - LABEL_WINDOW),
      first.start
    )
    const plus = PLUS.test(before)
    if (!plus) {
      if (first.date || first.text[0] !== "0") continue
      const labelled = LIST_LABEL.test(before)
      if (labelled || PART_START.test(before)) {
        const end = listEnd(text, groups, i)
        // Without a label, ten digits after "06" stay a Dutch mobile number.
        const mobile =
          first.text === "06" && end - i === 4 && groups[end].text.length === 2
        if (end - i >= 2 && (labelled || !mobile)) {
          i = end
          continue
        }
      }
      if (first.text.length >= PHONE_MIN_DIGITS && ID_LABEL.test(before))
        continue
    }
    let digits = 0
    let single = false
    let long = plus || first.text.length >= 3 || text[first.end] === ")"
    for (let j = i; j < groups.length; j++) {
      const g = groups[j]
      if (j > i) {
        if (g.date && !plus) break
        if (!GROUP_GAP.test(text.slice(groups[j - 1].end, g.start))) break
        if (g.text.length === 1) single = true
        if (g.text.length >= 5) long = true
      }
      digits += g.text.length
      if (digits > PHONE_MAX_DIGITS) break
      if (digits >= PHONE_MIN_DIGITS && (long || !single)) return true
    }
  }
  return false
}

/** The kinds found in `text`; never the matched text (contact details). */
export function textFindings(text: string): string[] {
  const kinds: string[] = []
  if (HTML.some((re) => re.test(text))) kinds.push("html")
  if (hasEmail(text)) kinds.push("email")
  if (hasPhone(text)) kinds.push("phone")
  if (URL_MARKER.test(text) || hasBareDomain(text)) kinds.push("url")
  return kinds
}
