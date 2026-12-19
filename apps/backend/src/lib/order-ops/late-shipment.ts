/**
 * Late-shipment detector (B135-04a). Pure, no I/O, no sending: finds supplier
 * orders the supplier accepted but never shipped within the SLA, and renders
 * the customer delay mail (nl/de/en). The caller (a later job) opens the
 * owner exception from `exception` and queues the mail through the normal
 * notice path, which applies governance and idempotency.
 *
 * The mail promises nothing: no refund, no new date, no order data beyond the
 * order reference the customer already has.
 */
export type LateInput = {
  supplier_order_id: string
  order_id: string
  store_id: string
  status: string
  /** When the supplier accepted the order. */
  accepted_at: Date | string | null
  shipments: number
  language: "nl" | "de" | "en"
}

export type LateShipment = {
  supplier_order_id: string
  order_id: string
  store_id: string
  language: LateInput["language"]
  days_late: number
  dedupe_key: string
  exception: { code: "supplier_late_shipment"; severity: "medium" }
}

const WAITING = new Set(["accepted", "processing"])
const DAY_MS = 86_400_000

export function lateShipmentSlaDays(
  env: Record<string, string | undefined> = process.env
): number {
  const n = Number(env.LATE_SHIPMENT_SLA_DAYS)
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : 5
}

export function detectLateShipments(
  rows: readonly LateInput[],
  now: Date,
  slaDays: number
): LateShipment[] {
  const out: LateShipment[] = []
  for (const r of rows) {
    if (!WAITING.has(r.status) || r.shipments > 0 || r.accepted_at === null)
      continue
    const t = new Date(r.accepted_at).getTime()
    if (Number.isNaN(t)) continue
    const overdue = now.getTime() - t - slaDays * DAY_MS
    if (overdue < 0) continue
    out.push({
      supplier_order_id: r.supplier_order_id,
      order_id: r.order_id,
      store_id: r.store_id,
      language: r.language,
      days_late: Math.floor(overdue / DAY_MS),
      dedupe_key: `late_shipment:${r.supplier_order_id}`,
      exception: { code: "supplier_late_shipment", severity: "medium" },
    })
  }
  return out.sort((a, b) => a.dedupe_key.localeCompare(b.dedupe_key))
}

export const DELAY_TEMPLATE_ID = "late-shipment-delay-v1"

const COPY = {
  nl: {
    subject: "Je bestelling is nog niet verzonden",
    greeting: "Hallo,",
    body: "Je bestelling is nog niet verzonden en dat duurt langer dan we verwacht hadden. We spreken met de leverancier en laten het je weten zodra er nieuws is.",
    options:
      "Je herroepingsrecht blijft gelden. Vragen? Antwoord via de beveiligde link in je orderbevestiging.",
    reference: "Bestelling",
    closing: "Met vriendelijke groet,\nKlantenservice",
  },
  de: {
    subject: "Deine Bestellung ist noch nicht versendet",
    greeting: "Hallo,",
    body: "Deine Bestellung wurde noch nicht versendet, und das dauert länger als erwartet. Wir sprechen mit dem Lieferanten und melden uns, sobald es Neuigkeiten gibt.",
    options:
      "Dein Widerrufsrecht bleibt bestehen. Fragen? Antworte über den sicheren Link in deiner Bestellbestätigung.",
    reference: "Bestellung",
    closing: "Mit freundlichen Grüßen\nKundenservice",
  },
  en: {
    subject: "Your order has not shipped yet",
    greeting: "Hello,",
    body: "Your order has not shipped yet and it is taking longer than we expected. We are talking to the supplier and will let you know as soon as there is news.",
    options:
      "Your right of withdrawal is unchanged. Questions? Reply through the secure link in your order confirmation.",
    reference: "Order",
    closing: "Kind regards,\nCustomer service",
  },
} as const

export function renderDelayMail(
  language: keyof typeof COPY,
  order_ref: string
): { template: string; subject: string; text: string } {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(order_ref))
    throw new Error("invalid_order_ref")
  const c = COPY[language]
  return {
    template: DELAY_TEMPLATE_ID,
    subject: c.subject,
    text: [
      c.greeting,
      "",
      c.body,
      "",
      c.options,
      "",
      `${c.reference}: ${order_ref}`,
      "",
      c.closing,
    ].join("\n"),
  }
}
