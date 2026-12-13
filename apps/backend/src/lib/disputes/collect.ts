import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { majorToMinor } from "../finance/medusa-facts"
import { TERMS_METADATA_KEY } from "../checkout/terms-record"
import type { EvidenceInput, EvidenceTermsInput } from "./evidence-pack"

/**
 * Collects the evidence facts of one order (B139-02). Read-only. Returns
 * null when the order does not exist or belongs to another store (the
 * caller answers 404 either way, so ids do not leak across stores).
 *
 * Sources: Medusa order + payments (query.graph), supplier_order shipments
 * and their status events, ac_notifications dispatch records (template,
 * status, sent_at only), and the invoicing module's first invoice (not
 * credit notes) when `modules.invoicing` is given. Terms acceptance comes
 * from the order metadata record stamped at checkout start (B138-03,
 * `ac_terms`: version, accepted_at, locale); an order without a valid record
 * (placed before B138-03) is `missing` (B145-03).
 * `extra` lets a later dispute module (B139-01) add the dispute, invoice or
 * terms record without changing this file.
 */
type Scope = { resolve: <T = unknown>(key: string) => T }

type ListFn = (
  filters: Record<string, unknown>,
  config?: Record<string, unknown>
) => Promise<any[]>

export const ORDER_FIELDS = [
  "id",
  "display_id",
  "created_at",
  "currency_code",
  "email",
  "total",
  "sales_channel_id",
  "metadata",
  "shipping_address.first_name",
  "shipping_address.last_name",
  "shipping_address.address_1",
  "shipping_address.address_2",
  "shipping_address.postal_code",
  "shipping_address.city",
  "shipping_address.country_code",
  "items.title",
  "items.quantity",
  "items.unit_price",
  "payment_collections.payments.id",
  "payment_collections.payments.provider_id",
  "payment_collections.payments.amount",
  "payment_collections.payments.captured_at",
  "payment_collections.payments.refunds.amount",
  "payment_collections.payments.refunds.created_at",
]

const minor = (v: unknown, cur: string) => majorToMinor(v, cur) ?? 0

/**
 * The checkout terms record of an order's metadata, or null when it is
 * absent or malformed (never invented: version and a valid time required).
 */
export function termsFromMetadata(
  metadata: unknown
): EvidenceTermsInput | null {
  const r = (metadata as Record<string, any> | null | undefined)?.[
    TERMS_METADATA_KEY
  ]
  if (!r || typeof r !== "object") return null
  const version = typeof r.version === "string" ? r.version : ""
  const at = typeof r.accepted_at === "string" ? r.accepted_at : ""
  if (!version || !at || Number.isNaN(Date.parse(at))) return null
  return {
    version,
    accepted_at: at,
    locale: typeof r.locale === "string" ? r.locale : null,
    method: "checkout_start",
  }
}

export async function collectEvidenceInput(
  scope: Scope,
  order_id: string,
  store_id: string,
  modules: { supplierOrder: string; notifications: string; invoicing?: string },
  extra: Partial<
    Pick<EvidenceInput, "invoice" | "terms" | "dispute" | "policy_urls">
  > = {}
): Promise<EvidenceInput | null> {
  const query = scope.resolve<{
    graph: (q: unknown) => Promise<{ data: any[] }>
  }>(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "order",
    fields: ORDER_FIELDS,
    filters: { id: order_id },
  })
  const o = data?.[0]
  if (!o || o.sales_channel_id !== store_id) return null
  const cur = String(o.currency_code ?? "").toLowerCase()

  const so = scope.resolve<{
    listShipments: ListFn
    listShipmentStatusEvents: ListFn
  }>(modules.supplierOrder)
  const shipments = await so.listShipments(
    { order_id, store_id },
    { take: 20, order: { created_at: "ASC" } }
  )
  const events = shipments.length
    ? await so.listShipmentStatusEvents(
        { shipment_id: shipments.map((s) => s.id) },
        { take: 500 }
      )
    : []

  const notes = scope.resolve<{ listNotificationDispatches: ListFn }>(
    modules.notifications
  )
  const dispatches = await notes.listNotificationDispatches(
    { subject_id: order_id },
    { take: 50, select: ["template", "status", "sent_at"] }
  )

  let invoice: EvidenceInput["invoice"]
  if (modules.invoicing) {
    const inv = scope.resolve<{ listAcInvoices: ListFn }>(modules.invoicing)
    const [row] = await inv.listAcInvoices(
      { order_id, store_id, series: "invoice" },
      {
        take: 1,
        order: { issued_at: "ASC" },
        select: ["number_text", "issued_at", "gross_minor", "currency"],
      }
    )
    invoice = row
      ? {
          number: String(row.number_text),
          issued_at: row.issued_at,
          total_minor: Number(row.gross_minor),
          currency_code: String(row.currency ?? cur),
        }
      : null
  }

  const sa = o.shipping_address ?? null
  const name = sa ? [sa.first_name, sa.last_name].filter(Boolean).join(" ") : ""
  return {
    order: {
      id: o.id,
      display_id: o.display_id ?? null,
      store_id,
      created_at: o.created_at,
      currency_code: cur,
      total_minor: minor(o.total, cur),
      email: o.email ?? null,
      customer_name: name || null,
      shipping_address: sa
        ? {
            address_1: sa.address_1,
            address_2: sa.address_2,
            postal_code: sa.postal_code,
            city: sa.city,
            country_code: sa.country_code,
          }
        : null,
      items: (o.items ?? []).map((i: any) => ({
        title: String(i?.title ?? ""),
        quantity: Number(i?.quantity ?? 0),
        unit_price_minor: minor(i?.unit_price, cur),
      })),
    },
    payments: (o.payment_collections ?? [])
      .flatMap((pc: any) => pc?.payments ?? [])
      .filter(Boolean)
      .map((p: any) => ({
        id: p.id,
        provider_id: p.provider_id ?? null,
        amount_minor: minor(p.amount, cur),
        captured_at: p.captured_at ?? null,
        refunds: (p.refunds ?? []).filter(Boolean).map((r: any) => ({
          amount_minor: minor(r.amount, cur),
          created_at: r.created_at ?? null,
        })),
      })),
    shipments: shipments.map((s) => ({
      id: s.id,
      carrier_code: s.carrier_code,
      tracking_number: s.tracking_number,
      status: s.status,
      source: s.source,
      delivered_at: s.delivered_at,
      events: events
        .filter((e) => e.shipment_id === s.id)
        .map((e) => ({
          status: e.status,
          source: e.source,
          observed_at: e.observed_at,
          applied: e.applied,
        })),
    })),
    comms: dispatches.map((d) => ({
      template: d.template,
      status: d.status,
      sent_at: d.sent_at,
    })),
    ...(invoice === undefined ? {} : { invoice }),
    terms: termsFromMetadata(o.metadata),
    ...extra,
  }
}
