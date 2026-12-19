import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { INVOICING_MODULE } from "../../modules/invoicing"
import type InvoicingModuleService from "../../modules/invoicing/service"
import type { InvoiceRow } from "../../modules/invoicing/service"
import { POST_PURCHASE_MODULE } from "../../modules/post-purchase"
import type PostPurchaseModuleService from "../../modules/post-purchase/service"
import { isCapturedOrder } from "../../modules/notifications/container"
import { emailLocale } from "../../modules/notifications/templates"
import { rateToBp, toMinor } from "./calc"
import {
  InvoiceError,
  buildCreditNoteDocument,
  buildInvoiceDocument,
  remainingGroups,
  returnedByRate,
  type OrderFacts,
  type Party,
} from "./document"
import { formatLog } from "../log"
import { sellerFromEnv } from "./seller"
import { capturedAtOf, supplyDateOf, type ShipmentFacts } from "./supply-date"
import { SUPPLIER_ORDER_MODULE } from "../../modules/supplier-order"
import type SupplierOrderModuleService from "../../modules/supplier-order/service"

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

const ORDER_FIELDS = [
  "id",
  "display_id",
  "created_at",
  "email",
  "locale",
  "currency_code",
  "total",
  "sales_channel_id",
  "items.id",
  "items.title",
  "items.variant_title",
  "items.quantity",
  "items.total",
  "items.tax_lines.rate",
  "shipping_methods.name",
  "shipping_methods.total",
  "shipping_methods.tax_lines.rate",
  "shipping_address.first_name",
  "shipping_address.last_name",
  "shipping_address.company",
  "shipping_address.address_1",
  "shipping_address.address_2",
  "shipping_address.postal_code",
  "shipping_address.city",
  "shipping_address.country_code",
  "billing_address.first_name",
  "billing_address.last_name",
  "billing_address.company",
  "billing_address.address_1",
  "billing_address.address_2",
  "billing_address.postal_code",
  "billing_address.city",
  "billing_address.country_code",
  "payment_collections.status",
  "payment_collections.payments.captured_at",
  "payment_collections.payments.provider_id",
]

function partyOf(a: any): Party {
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "")
  return {
    name: [
      s(a?.company),
      [s(a?.first_name), s(a?.last_name)].filter(Boolean).join(" "),
    ]
      .filter(Boolean)
      .join(", "),
    address_lines: [
      s(a?.address_1),
      s(a?.address_2),
      [s(a?.postal_code), s(a?.city)].filter(Boolean).join(" "),
    ].filter(Boolean),
    country_code: s(a?.country_code),
  }
}

/**
 * One rate per line: the sum of its tax line rates (Medusa lines carry one).
 * A line without tax lines fails loudly: a 0 % invoice must be an explicit
 * decision, never a silent default.
 */
function rateOf(taxLines: any[] | undefined, what: string): number {
  if (!taxLines?.length) {
    throw new InvoiceError(
      "missing_tax_line",
      409,
      `${what} has no tax line, the VAT rate is unknown`
    )
  }
  return taxLines.reduce((s, t) => s + rateToBp(t?.rate), 0)
}

export function orderFactsOf(order: any): OrderFacts {
  const currency = String(order.currency_code ?? "eur")
  if (currency.toLowerCase() !== "eur") {
    throw new InvoiceError(
      "currency_unsupported",
      409,
      "invoices are issued in EUR only"
    )
  }
  const locale = emailLocale(order.locale, order.shipping_address?.country_code)
  const items = (order.items ?? []).map((i: any) => {
    const qty = Math.max(1, Math.round(Number(i.quantity) || 1))
    const gross = toMinor(i.total, currency)
    return {
      order_line_id: typeof i.id === "string" ? i.id : undefined,
      title: String(i.title ?? ""),
      variant_title: i.variant_title ? String(i.variant_title) : null,
      quantity: qty,
      unit_gross_minor: Math.round(gross / qty),
      gross_minor: gross,
      rate_bp: rateOf(i.tax_lines, `item ${i.title ?? ""}`),
    }
  })
  const shipping = (order.shipping_methods ?? []).map((m: any) => ({
    name: String(m.name ?? "Shipping"),
    gross_minor: toMinor(m.total, currency),
    rate_bp:
      toMinor(m.total, currency) === 0 ? 0 : rateOf(m.tax_lines, "shipping"),
  }))
  return {
    display_id: order.display_id,
    created_at: new Date(order.created_at).toISOString(),
    currency_code: currency,
    locale,
    buyer: partyOf(
      order.billing_address?.address_1
        ? order.billing_address
        : order.shipping_address
    ),
    total_minor: toMinor(order.total, currency),
    items,
    shipping,
  }
}

async function loadOrder(container: MedusaContainer, order_id: string) {
  const query = container.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const { data } = await query.graph({
    entity: "order",
    fields: ORDER_FIELDS,
    filters: { id: order_id },
  })
  return data[0] ?? null
}

/**
 * Supplier orders and their transitions (B165-03), or null when the order has
 * none in this store (then the invoice uses the payment date).
 */
async function shipmentFactsOf(
  container: MedusaContainer,
  order_id: string,
  store_id: string
): Promise<ShipmentFacts | null> {
  const svc = container.resolve<SupplierOrderModuleService>(
    SUPPLIER_ORDER_MODULE
  )
  try {
    const t = (await svc.getTrace(order_id, store_id)) as any
    return {
      supplier_orders: (t.supplier_orders ?? []).map((o: any) => ({
        id: String(o.id),
        status: String(o.status),
      })),
      transitions: (t.supplier_orders ?? []).flatMap((o: any) =>
        (o.transitions ?? []).map((x: any) => ({
          supplier_order_id: String(o.id),
          to_status: String(x.to),
          at: x.at,
        }))
      ),
    }
  } catch (e) {
    if ((e as { status?: number })?.status === 404) return null
    throw e
  }
}

/**
 * Issues (once) the invoice of a paid order. The order must have been paid
 * through the verified Stripe path, like the confirmation e-mail.
 */
export async function ensureInvoice(
  container: MedusaContainer,
  order_id: string
): Promise<{ invoice: InvoiceRow; created: boolean }> {
  const order = await loadOrder(container, order_id)
  if (!order) throw new InvoiceError("not_found", 404, "order not found")
  if (!isCapturedOrder(order))
    throw new InvoiceError("not_paid", 409, "the order is not paid")
  if (typeof order.sales_channel_id !== "string")
    throw new InvoiceError("no_store", 409, "the order has no store")
  const svc = container.resolve<InvoicingModuleService>(INVOICING_MODULE)
  const existing = (
    await svc.listForOrder(order.sales_channel_id, order_id)
  ).find((r) => r.series === "invoice")
  if (existing) return { invoice: existing, created: false }
  const seller = sellerFromEnv()
  if (!seller.complete) {
    // A numbered invoice is immutable: never burn a number on placeholders.
    throw new InvoiceError(
      "seller_not_configured",
      409,
      "LEGAL_SELLER_* is incomplete, no invoice is issued"
    )
  }
  const facts = orderFactsOf(order)
  facts.supply = supplyDateOf(
    await shipmentFactsOf(container, order_id, order.sales_channel_id),
    capturedAtOf(order) ?? facts.created_at
  )
  const document = buildInvoiceDocument(facts, seller)
  return svc.issueInvoice({
    store_id: order.sales_channel_id,
    order_id,
    seller_key: seller.key,
    document,
    issued_at: new Date(),
  })
}

/** Issues (once) the credit note of a succeeded refund, after the invoice. */
export async function ensureCreditNote(
  container: MedusaContainer,
  store_id: string,
  refund_request_id: string
): Promise<{ invoice: InvoiceRow; created: boolean }> {
  const post =
    container.resolve<PostPurchaseModuleService>(POST_PURCHASE_MODULE)
  const refund = await post.getRefund(refund_request_id, store_id)
  if (refund.status !== "succeeded")
    throw new InvoiceError(
      "refund_not_succeeded",
      409,
      "the refund has not succeeded"
    )
  const { invoice: original } = await ensureInvoice(container, refund.order_id)
  if (
    String(refund.currency).toUpperCase() !== original.currency.toUpperCase()
  ) {
    throw new InvoiceError(
      "currency_mismatch",
      409,
      "the refund currency differs from the invoice currency"
    )
  }
  let returned: { rate_bp: number; gross_minor: number }[] = []
  if (refund.return_request_id) {
    const ret = await post
      .getReturn(refund.return_request_id, store_id)
      .catch(() => null)
    if (ret) returned = returnedByRate(original.document, ret.lines)
  }
  const svc = container.resolve<InvoicingModuleService>(INVOICING_MODULE)
  return svc.issueCreditNote({
    store_id,
    order_id: refund.order_id,
    seller_key: original.seller_key,
    original_invoice_id: original.id,
    refund_request_id,
    build: ({ original: o, prior }) =>
      buildCreditNoteDocument(
        o.document,
        { number_text: o.number_text, issued_at: o.issued_at },
        refund.amount_minor,
        remainingGroups(
          o.document,
          prior.map((p) => p.document)
        ),
        returned
      ),
    issued_at: new Date(),
  })
}

export type ReconcileResult = {
  issued: string[]
  failed: { refund_request_id: string; code: string }[]
}

/**
 * Issues the credit notes still missing for the order's succeeded refunds
 * (the refund event is emitted once, so this is the recovery path). Each
 * failure is logged and reported, never thrown.
 */
export async function ensureCreditNotesForOrder(
  container: MedusaContainer,
  store_id: string,
  order_id: string
): Promise<ReconcileResult> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as any
  const refunds = await container
    .resolve<PostPurchaseModuleService>(POST_PURCHASE_MODULE)
    .listRefunds({ store_id, order_id, status: "succeeded", limit: 100 })
  const out: ReconcileResult = { issued: [], failed: [] }
  // Oldest first, so credit numbers follow the order of the refunds.
  for (const r of [...refunds].reverse()) {
    try {
      const { invoice, created } = await ensureCreditNote(
        container,
        store_id,
        r.id
      )
      if (created) out.issued.push(invoice.id)
    } catch (e) {
      const code = (e as { code?: string })?.code ?? "error"
      logger.error(
        formatLog("invoicing", "credit_note.failed", {
          refund_request_id: r.id,
          order_id,
          code,
        })
      )
      out.failed.push({ refund_request_id: r.id, code })
    }
  }
  return out
}
