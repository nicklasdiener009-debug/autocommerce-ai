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
  type OrderFacts,
  type Party,
} from "./document"
import { sellerFromEnv } from "./seller"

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
    name: [s(a?.company), [s(a?.first_name), s(a?.last_name)].filter(Boolean).join(" ")]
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

/** One rate per line: the sum of its tax line rates (Medusa lines carry one). */
function rateOf(taxLines: any[] | undefined): number {
  return (taxLines ?? []).reduce((s, t) => s + rateToBp(t?.rate ?? 0), 0)
}

export function orderFactsOf(order: any): OrderFacts {
  const locale = emailLocale(order.locale, order.shipping_address?.country_code)
  const items = (order.items ?? []).map((i: any) => {
    const qty = Math.max(1, Math.round(Number(i.quantity) || 1))
    const gross = toMinor(i.total)
    return {
      title: String(i.title ?? ""),
      variant_title: i.variant_title ? String(i.variant_title) : null,
      quantity: qty,
      unit_gross_minor: Math.round(gross / qty),
      gross_minor: gross,
      rate_bp: rateOf(i.tax_lines),
    }
  })
  const shipping = (order.shipping_methods ?? []).map((m: any) => ({
    name: String(m.name ?? "Shipping"),
    gross_minor: toMinor(m.total),
    rate_bp: rateOf(m.tax_lines),
  }))
  return {
    display_id: order.display_id,
    created_at: new Date(order.created_at).toISOString(),
    currency_code: String(order.currency_code ?? "eur"),
    locale,
    buyer: partyOf(order.billing_address?.address_1 ? order.billing_address : order.shipping_address),
    total_minor: toMinor(order.total),
    items,
    shipping,
  }
}

async function loadOrder(container: MedusaContainer, order_id: string) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
  const { data } = await query.graph({
    entity: "order",
    fields: ORDER_FIELDS,
    filters: { id: order_id },
  })
  return data[0] ?? null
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
  const seller = sellerFromEnv()
  const svc = container.resolve<InvoicingModuleService>(INVOICING_MODULE)
  const existing = (await svc.listForOrder(order.sales_channel_id, order_id)).find(
    (r) => r.series === "invoice"
  )
  if (existing) return { invoice: existing, created: false }
  const document = buildInvoiceDocument(orderFactsOf(order), seller)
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
  const refund = await container
    .resolve<PostPurchaseModuleService>(POST_PURCHASE_MODULE)
    .getRefund(refund_request_id, store_id)
  if (refund.status !== "succeeded")
    throw new InvoiceError("refund_not_succeeded", 409, "the refund has not succeeded")
  const { invoice: original } = await ensureInvoice(container, refund.order_id)
  const svc = container.resolve<InvoicingModuleService>(INVOICING_MODULE)
  const document = buildCreditNoteDocument(
    original.document,
    { number_text: original.number_text, issued_at: original.issued_at },
    refund.amount_minor
  )
  return svc.issueCreditNote({
    store_id,
    order_id: refund.order_id,
    seller_key: original.seller_key,
    document,
    original_invoice_id: original.id,
    refund_request_id,
    issued_at: new Date(),
  })
}
