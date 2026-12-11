import { normalise } from "./classify"
import {
  SupportToolRunner,
  TOOLS_BY_CATEGORY,
  type KnowledgeScope,
  type OrderFacts,
  type OrderFactsPort,
  type OrderStatusLabel,
  type ShipmentStatusLabel,
  type ToolCall,
} from "./tools"
import type { KnowledgeView, SupportCategory, SupportLanguage } from "./types"

/**
 * Draft composer (commerce-operations.md 5.4, frozen v1). A fixed template
 * per category and language, filled only with approved knowledge (5.3) and
 * facts of a verified order (5.2). The customer's own text is never copied
 * into a draft and never chooses a template, tool or action. Every draft
 * lists its evidence refs and passes `findProhibited` before it is stored.
 */

export const DRAFT_TEMPLATE_VERSION = "v1"

/** The knowledge key each category's template is grounded on. */
export const TEMPLATE_KNOWLEDGE: Readonly<Record<SupportCategory, string>> = {
  order_status: "order_status_help",
  shipping: "shipping_policy",
  delivery_delay: "delivery_times",
  product_info: "product_questions",
  availability: "stock_policy",
  cancellation: "cancellation_policy",
  return: "return_policy",
  refund: "refund_policy",
  damaged: "damaged_item_policy",
  wrong_item: "wrong_item_policy",
  payment: "payment_methods",
  complaint: "complaint_handling",
  privacy_request: "privacy_contact",
  fraud_concern: "fraud_handling",
  other: "general_contact",
}

/**
 * Template id: category, language and variant (`order` when a verified order
 * grounds the draft, else `basic`), so a draft after verification is not
 * "the same template twice" as the one before it.
 */
export type TemplateVariant = "order" | "basic"
export const templateId = (
  c: SupportCategory,
  l: SupportLanguage,
  variant: TemplateVariant
) => `tpl_${c}_${l}_${variant}_${DRAFT_TEMPLATE_VERSION}`

/** The variant a case gets: `order` only for order categories with a verified order. */
export const templateVariant = (
  c: SupportCategory,
  verified_order_id: string | null
): TemplateVariant =>
  verified_order_id && TOOLS_BY_CATEGORY[c].includes("order.status")
    ? "order"
    : "basic"

type Phrases = {
  greeting: string
  closing: string
  ack: Record<SupportCategory, string>
  verify: string
  escalated: string
  orderStatus: (label: string) => string
  shipment: (label: string) => string
  tracking: (carrier: string, tracking: string) => string
  status: Record<OrderStatusLabel, string>
  shipmentStatus: Record<ShipmentStatusLabel, string>
}

const PHRASES: Record<SupportLanguage, Phrases> = {
  en: {
    greeting: "Hello,",
    closing: "Kind regards,\nCustomer service",
    ack: {
      order_status: "Thank you for your question about your order.",
      shipping: "Thank you for your question about shipping.",
      delivery_delay:
        "Thank you for letting us know that your delivery is taking longer than expected.",
      product_info: "Thank you for your question about our product.",
      availability: "Thank you for your question about availability.",
      cancellation: "Thank you for your message about cancelling your order.",
      return: "Thank you for your message about a return.",
      refund: "Thank you for your message about a refund.",
      damaged: "We are sorry to hear that your item arrived damaged.",
      wrong_item: "We are sorry to hear that you received a different item.",
      payment: "Thank you for your question about payment.",
      complaint: "Thank you for your feedback. We take it seriously.",
      privacy_request: "Thank you for your request about your personal data.",
      fraud_concern: "Thank you for reporting this to us.",
      other: "Thank you for your message.",
    },
    verify:
      "For details about a specific order, please reply through the secure link in your order confirmation so that we can verify the order first.",
    escalated:
      "A colleague will review your message personally and get back to you.",
    orderStatus: (l) => `The current status of your order: ${l}.`,
    shipment: (l) => `Shipment status: ${l}.`,
    tracking: (c, t) => `Carrier: ${c}. Tracking number: ${t}.`,
    status: {
      pending: "being processed",
      completed: "completed",
      canceled: "cancelled",
      requires_action: "waiting for an action",
      archived: "archived",
      unknown: "not available",
    },
    shipmentStatus: {
      pending: "being prepared",
      in_transit: "in transit",
      out_for_delivery: "out for delivery",
      delivered: "delivered",
      exception: "delayed by the carrier",
      lost: "under investigation",
      returned_to_sender: "returned to sender",
    },
  },
  nl: {
    greeting: "Hallo,",
    closing: "Met vriendelijke groet,\nKlantenservice",
    ack: {
      order_status: "Bedankt voor je vraag over je bestelling.",
      shipping: "Bedankt voor je vraag over verzending.",
      delivery_delay:
        "Bedankt voor je bericht dat je levering langer duurt dan verwacht.",
      product_info: "Bedankt voor je vraag over ons product.",
      availability: "Bedankt voor je vraag over de beschikbaarheid.",
      cancellation:
        "Bedankt voor je bericht over het annuleren van je bestelling.",
      return: "Bedankt voor je bericht over een retour.",
      refund: "Bedankt voor je bericht over een terugbetaling.",
      damaged: "Wat vervelend dat je artikel beschadigd is aangekomen.",
      wrong_item: "Wat vervelend dat je een ander artikel hebt ontvangen.",
      payment: "Bedankt voor je vraag over de betaling.",
      complaint: "Bedankt voor je feedback. We nemen die serieus.",
      privacy_request: "Bedankt voor je verzoek over je persoonsgegevens.",
      fraud_concern: "Bedankt dat je dit aan ons meldt.",
      other: "Bedankt voor je bericht.",
    },
    verify:
      "Voor details over een specifieke bestelling vragen we je te reageren via de beveiligde link in je orderbevestiging, zodat we de bestelling eerst kunnen controleren.",
    escalated:
      "Een collega bekijkt je bericht persoonlijk en neemt contact met je op.",
    orderStatus: (l) => `De huidige status van je bestelling: ${l}.`,
    shipment: (l) => `Status van de zending: ${l}.`,
    tracking: (c, t) => `Vervoerder: ${c}. Trackingnummer: ${t}.`,
    status: {
      pending: "in behandeling",
      completed: "afgerond",
      canceled: "geannuleerd",
      requires_action: "wacht op een actie",
      archived: "gearchiveerd",
      unknown: "niet beschikbaar",
    },
    shipmentStatus: {
      pending: "wordt voorbereid",
      in_transit: "onderweg",
      out_for_delivery: "wordt vandaag bezorgd",
      delivered: "bezorgd",
      exception: "vertraagd bij de vervoerder",
      lost: "in onderzoek",
      returned_to_sender: "teruggestuurd naar de afzender",
    },
  },
  de: {
    greeting: "Guten Tag,",
    closing: "Mit freundlichen Grüßen\nKundenservice",
    ack: {
      order_status: "Vielen Dank für Ihre Frage zu Ihrer Bestellung.",
      shipping: "Vielen Dank für Ihre Frage zum Versand.",
      delivery_delay:
        "Vielen Dank für Ihren Hinweis, dass Ihre Lieferung länger dauert als erwartet.",
      product_info: "Vielen Dank für Ihre Frage zu unserem Produkt.",
      availability: "Vielen Dank für Ihre Frage zur Verfügbarkeit.",
      cancellation:
        "Vielen Dank für Ihre Nachricht zur Stornierung Ihrer Bestellung.",
      return: "Vielen Dank für Ihre Nachricht zu einer Rücksendung.",
      refund: "Vielen Dank für Ihre Nachricht zu einer Erstattung.",
      damaged: "Es tut uns leid, dass Ihr Artikel beschädigt angekommen ist.",
      wrong_item:
        "Es tut uns leid, dass Sie einen anderen Artikel erhalten haben.",
      payment: "Vielen Dank für Ihre Frage zur Zahlung.",
      complaint: "Vielen Dank für Ihr Feedback. Wir nehmen es ernst.",
      privacy_request:
        "Vielen Dank für Ihre Anfrage zu Ihren personenbezogenen Daten.",
      fraud_concern: "Vielen Dank, dass Sie uns das melden.",
      other: "Vielen Dank für Ihre Nachricht.",
    },
    verify:
      "Für Details zu einer bestimmten Bestellung antworten Sie bitte über den sicheren Link in Ihrer Bestellbestätigung, damit wir die Bestellung zuerst prüfen können.",
    escalated:
      "Eine Kollegin oder ein Kollege prüft Ihre Nachricht persönlich und meldet sich bei Ihnen.",
    orderStatus: (l) => `Der aktuelle Status Ihrer Bestellung: ${l}.`,
    shipment: (l) => `Status der Sendung: ${l}.`,
    tracking: (c, t) => `Versanddienstleister: ${c}. Sendungsnummer: ${t}.`,
    status: {
      pending: "in Bearbeitung",
      completed: "abgeschlossen",
      canceled: "storniert",
      requires_action: "wartet auf eine Aktion",
      archived: "archiviert",
      unknown: "nicht verfügbar",
    },
    shipmentStatus: {
      pending: "wird vorbereitet",
      in_transit: "unterwegs",
      out_for_delivery: "in der Zustellung",
      delivered: "zugestellt",
      exception: "beim Versanddienstleister verzögert",
      lost: "in Klärung",
      returned_to_sender: "an den Absender zurückgesandt",
    },
  },
}

/** Shapes accepted from stored shipment data; anything else is left out. */
const TRACKING_FORMAT = /^[A-Za-z0-9-]{4,40}$/
const CARRIER_FORMAT = /^[A-Za-z0-9 .&-]{1,40}$/

// ----- prohibited content ---------------------------------------------------

export const PROHIBITED_CODES = [
  "refund_promise",
  "discount_promise",
  "exception_promise",
  "action_claim",
  "delivery_date",
  "unstored_tracking",
] as const
export type ProhibitedCode = (typeof PROHIBITED_CODES)[number]

const MONTHS =
  "january|february|march|april|june|july|august|september|october|november|december|januari|februari|maart|mei|juni|juli|augustus|oktober|januar|februar|marz|juni|juli|dezember"
const DAYS =
  "monday|tuesday|wednesday|thursday|friday|saturday|sunday|maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag"

const PROHIBITED: Record<
  Exclude<ProhibitedCode, "unstored_tracking">,
  RegExp[]
> = {
  refund_promise: [
    /\b(we|i) (will|shall|are going to) (refund|reimburse|pay you back|issue (a|your) refund)/,
    /\b(we'll|i'll) (refund|reimburse)/,
    /\byou( will|'ll) (get|receive) (a |your )?(full )?(refund|money back)\b/,
    /\brefund (has been|is|was) (approved|issued|processed|granted)\b/,
    /\brefund (will be|is being|shall be) (issued|processed|paid|sent|transferred|approved)\b/,
    /\byour (money|payment|refund) will be (returned|refunded|paid back|transferred|sent back)\b/,
    /\bterugbetaling (wordt|zal worden) (uitgevoerd|verwerkt|overgemaakt|goedgekeurd)\b/,
    /\b(erstattung|ruckzahlung) wird (veranlasst|bearbeitet|uberwiesen|ausgezahlt|genehmigt)\b/,
    /\bmoney[- ]back guarantee/,
    /\b(wij|we|ik) (zullen|gaan) .{0,30}(terugbetalen|terugstorten|vergoeden)\b/,
    /\b(je|u) (krijgt|ontvangt) (je |uw )?(volledige )?(geld|aankoopbedrag) terug\b/,
    /\bterugbetaling is (goedgekeurd|verwerkt|uitgevoerd)\b/,
    /\b(wir|ich) (werden|erstatten|zahlen) .{0,30}(erstatten|zuruck|zuruckzahlen)\b/,
    /\bwir erstatten\b/,
    /\b(sie|du) (bekommen|bekommst|erhalten|erhaltst) (ihr|dein|den) (geld|kaufpreis) zuruck\b/,
    /\berstattung (wurde|ist|wird) (genehmigt|veranlasst|bearbeitet|ausgefuhrt)\b/,
  ],
  discount_promise: [
    /\b(discount|voucher|coupon|promo ?code|store credit|korting|kortingscode|tegoedbon|waardebon|rabatt|gutschein|preisnachlass)\b/,
    /\b\d{1,3} ?% (off|korting|rabatt)\b/,
  ],
  exception_promise: [
    /\b(as an exception|exceptionally|just this once|make an exception|bij (wijze van )?uitzondering|uitzonderlijk|ausnahmsweise|als ausnahme|eine ausnahme machen)\b/,
  ],
  action_claim: [
    /\b(we|i) (have|'ve) (cancelled|canceled|refunded|replaced|reimbursed)\b/,
    /\byour order (has been|was) (cancelled|canceled|refunded)\b/,
    /\b(wij hebben|we hebben|ik heb) .{0,30}(geannuleerd|terugbetaald|vervangen)\b/,
    /\b(wir haben|ich habe) .{0,30}(storniert|erstattet|ersetzt)\b/,
  ],
  delivery_date: [
    // Day and month (24.12., 3/4/2027); a price such as 4.95 or 1.10 has no
    // second separator and never matches.
    /\b(0?[1-9]|[12]\d|3[01])[./](0?[1-9]|1[0-2])[./](\d{4}|\d{2})?(?!\d)/,
    /\b\d{4}-\d{2}-\d{2}\b/,
    /\b(0?[1-9]|[12]\d|3[01])-(0?[1-9]|1[0-2])-(\d{4}|\d{2})\b/,
    new RegExp(`\\b(${MONTHS})\\b`),
    new RegExp(`\\b(on|by|before|op|uiterlijk|voor|am|bis|vor) (${DAYS})\\b`),
    /\b(tomorrow|overmorgen|ubermorgen|next week|volgende week|nachste woche)\b/,
  ],
}

/**
 * Tokens that look like tracking numbers: 10+ letters and digits, mixed.
 * Pure digit runs (phone numbers, chamber of commerce numbers) and VAT or
 * IBAN shapes are not tracking numbers.
 */
const TOKEN = /\b[a-z0-9]{10,}\b/g
const NOT_TRACKING = [
  /^[a-z]{2}\d{9}b\d{2}$/, // NL VAT
  /^(de|at|be|fr|it|es)[a-z]?\d{8,11}$/, // other EU VAT shapes
  /^[a-z]{2}\d{2}[a-z0-9]{11,30}$/, // IBAN (15+ characters; UPU tracking numbers have 13)
]
const trackingLike = (tok: string) =>
  /\d/.test(tok) && /[a-z]/.test(tok) && !NOT_TRACKING.some((p) => p.test(tok))

/**
 * Prohibited content in a draft (5.4): promises of refunds, discounts or
 * exceptions, claims that an action was taken, delivery dates, and any
 * tracking-like token that is not a stored value passed in `allowedTokens`.
 */
export function findProhibited(
  text: string,
  allowedTokens: readonly string[] = []
): ProhibitedCode[] {
  const t = normalise(text)
  const found: ProhibitedCode[] = []
  for (const code of Object.keys(PROHIBITED) as (keyof typeof PROHIBITED)[]) {
    if (PROHIBITED[code].some((p) => p.test(t))) found.push(code)
  }
  const allowed = new Set(allowedTokens.map((a) => a.toLowerCase()))
  const tokens = (t.match(TOKEN) ?? []).filter(trackingLike)
  if (tokens.some((tok) => !allowed.has(tok))) found.push("unstored_tracking")
  return found
}

// ----- composer ----------------------------------------------------------------

export type DraftCase = {
  store_id: string
  market: string | null
  language: SupportLanguage
  category: SupportCategory
  /** Set only by identity verification (5.2); null otherwise. */
  verified_order_id: string | null
}

export type DraftInput = {
  case: DraftCase
  /** Candidate knowledge items; only grounding ones are used. */
  knowledge: readonly KnowledgeView[]
  orderFacts: OrderFactsPort
  /** The case is escalated or about to be: add the hand-over sentence. */
  escalated: boolean
  now: Date
}

export type Draft = {
  body: string
  template_id: string
  evidence_refs: string[]
  tools_used: ToolCall[]
  missing_knowledge: string[]
  knowledge_conflicts: string[]
  used_order_facts: boolean
  /** Non-empty means the draft must not be stored. */
  prohibited: ProhibitedCode[]
}

export async function composeDraft(input: DraftInput): Promise<Draft> {
  const c = input.case
  const p = PHRASES[c.language]
  const scope: KnowledgeScope = {
    store_id: c.store_id,
    market: c.market,
    language: c.language,
    now: input.now,
  }
  const runner = new SupportToolRunner({
    category: c.category,
    verified_order_id: c.verified_order_id,
    knowledge: input.knowledge,
    scope,
    orderFacts: input.orderFacts,
  })
  const parts: string[] = [p.greeting, p.ack[c.category]]
  const evidence: string[] = []
  const missing: string[] = []
  const conflicts: string[] = []
  const allowedTokens: string[] = []
  let usedOrder = false

  const key = TEMPLATE_KNOWLEDGE[c.category]
  const sel = runner.lookupKnowledge(key)
  if (sel.item) {
    parts.push(sel.item.body.trim())
    evidence.push(`knowledge:${sel.item.id}:v${sel.item.version}`)
  } else if (sel.conflict) conflicts.push(key)
  else missing.push(key)

  const wantsOrder = runner.allowed("order.status")
  if (wantsOrder && c.verified_order_id) {
    const status = await runner.orderStatus()
    if (status) {
      parts.push(p.orderStatus(p.status[status]))
      evidence.push(`order:${c.verified_order_id}:status`)
      usedOrder = true
    }
    if (runner.allowed("order.shipment")) {
      const shipment: OrderFacts["shipment"] = await runner.orderShipment()
      if (shipment) {
        parts.push(p.shipment(p.shipmentStatus[shipment.status]))
        evidence.push(`order:${c.verified_order_id}:shipment`)
        usedOrder = true
        const tn = shipment.tracking_number
        const carrier = shipment.carrier
        if (
          tn &&
          carrier &&
          TRACKING_FORMAT.test(tn) &&
          CARRIER_FORMAT.test(carrier)
        ) {
          parts.push(p.tracking(carrier, tn))
          allowedTokens.push(tn)
        }
      }
    }
  } else if (wantsOrder) {
    parts.push(p.verify)
  }
  if (input.escalated) parts.push(p.escalated)
  parts.push(p.closing)

  const body = parts.join("\n\n")
  return {
    body,
    template_id: templateId(
      c.category,
      c.language,
      templateVariant(c.category, c.verified_order_id)
    ),
    evidence_refs: evidence,
    tools_used: runner.calls,
    missing_knowledge: missing,
    knowledge_conflicts: conflicts,
    used_order_facts: usedOrder,
    prohibited: findProhibited(body, allowedTokens),
  }
}
