/**
 * Dispute evidence pack (B139-02, docs/operations/dispute-runbook.md).
 *
 * Pure: takes the facts already recorded for one order and returns a JSON
 * pack plus a plain-text rendering an owner can paste into the Stripe
 * dispute form. Nothing here talks to Stripe or submits anything.
 *
 * Privacy: only data that is on the order itself (customer name, order
 * e-mail, shipping address) is included. No phone, IP, billing address,
 * mail bodies, tracking URLs (they can carry tokens) or provider payloads.
 * Every string is stripped of control characters and length-capped.
 *
 * A section without data is never invented: it is `missing` (we have no
 * record) or `not_available` (this build has no source for it yet) and is
 * listed in `gaps`, so the owner knows what to add by hand.
 */

import { currencyExponent } from "../finance/medusa-facts"

export const EVIDENCE_SCHEMA = "ac.dispute_evidence.v1"

export type SectionStatus = "ok" | "missing" | "not_available"

export type EvidenceOrderInput = {
  id: string
  display_id?: number | string | null
  store_id: string
  created_at: string | Date
  currency_code: string
  total_minor: number | bigint
  email?: string | null
  customer_name?: string | null
  shipping_address?: {
    address_1?: string | null
    address_2?: string | null
    postal_code?: string | null
    city?: string | null
    country_code?: string | null
  } | null
  items: {
    title: string
    quantity: number
    unit_price_minor?: number | bigint
  }[]
}

export type EvidencePaymentInput = {
  id: string
  provider_id?: string | null
  amount_minor: number | bigint
  captured_at?: string | Date | null
  refunds?: {
    amount_minor: number | bigint
    created_at?: string | Date | null
  }[]
}

export type EvidenceInvoiceInput = {
  number: string
  issued_at: string | Date
  total_minor: number | bigint
  currency_code: string
}

export type EvidenceShipmentInput = {
  id: string
  carrier_code?: string | null
  tracking_number?: string | null
  status: string
  source?: string | null
  delivered_at?: string | Date | null
  events: {
    status: string
    source?: string | null
    observed_at: string | Date
    applied?: boolean
  }[]
}

export type EvidenceCommInput = {
  template: string
  status: string
  sent_at?: string | Date | null
}

export type EvidenceTermsInput = {
  version: string
  accepted_at: string | Date
  /** e.g. "checkout_checkbox"; free text, capped. */
  method?: string | null
  /** Market locale the terms were shown in (B145-03), e.g. "nl-NL". */
  locale?: string | null
}

export type EvidenceInput = {
  order: EvidenceOrderInput
  payments: EvidencePaymentInput[]
  /** undefined = no invoice source in this build; null = source exists, no invoice. */
  invoice?: EvidenceInvoiceInput | null
  shipments: EvidenceShipmentInput[]
  comms: EvidenceCommInput[]
  /** undefined = acceptance is not recorded by this build; null = no record. */
  terms?: EvidenceTermsInput | null
  /** Public policy URLs of the store (refund, shipping, terms). */
  policy_urls?: { refund?: string; shipping?: string; terms?: string }
  dispute?: { id?: string; reason?: string; due_by?: string | Date } | null
}

export type EvidencePack = {
  schema: typeof EVIDENCE_SCHEMA
  generated_at: string
  order_id: string
  store_id: string
  dispute: { id: string | null; reason: string | null; due_by: string | null }
  sections: {
    order: { status: SectionStatus; data: Record<string, unknown> | null }
    payment: { status: SectionStatus; data: Record<string, unknown>[] }
    invoice: { status: SectionStatus; data: Record<string, unknown> | null }
    shipping: { status: SectionStatus; data: Record<string, unknown>[] }
    delivery_proof: {
      status: SectionStatus
      data: Record<string, unknown> | null
    }
    customer_comms: { status: SectionStatus; data: Record<string, unknown>[] }
    terms_acceptance: {
      status: SectionStatus
      data: Record<string, unknown> | null
    }
  }
  gaps: string[]
  /** Field names follow Stripe's dispute evidence object; owner submits by hand. */
  stripe_evidence: Record<string, string>
}

const MAX = 200

/** Drops control characters (incl. CR/LF) and caps length. */
export function clean(v: unknown, max = MAX): string {
  if (v === null || v === undefined) return ""
  return String(v)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
}

function iso(v: string | Date | null | undefined): string | null {
  if (v === null || v === undefined || v === "") return null
  const d = v instanceof Date ? v : new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

function money(minor: number | bigint, currency: string): string {
  const c = clean(currency, 3).toLowerCase()
  const exp = currencyExponent(c)
  const n = typeof minor === "bigint" ? minor : BigInt(Math.trunc(minor))
  const neg = n < 0n
  const abs = neg ? -n : n
  const unit = 10n ** BigInt(exp)
  const frac = exp ? "." + (abs % unit).toString().padStart(exp, "0") : ""
  return `${neg ? "-" : ""}${abs / unit}${frac} ${c.toUpperCase()}`
}

function minorStr(v: number | bigint): string {
  return (typeof v === "bigint" ? v : BigInt(Math.trunc(v))).toString()
}

const TRANSIT = new Set(["in_transit", "out_for_delivery", "delivered"])

export function buildEvidencePack(
  input: EvidenceInput,
  now: Date = new Date()
): EvidencePack {
  const o = input.order
  const cur = clean(o.currency_code, 3).toLowerCase()
  const gaps: string[] = []

  const addr = o.shipping_address
  const addressLine = addr
    ? [
        addr.address_1,
        addr.address_2,
        addr.postal_code,
        addr.city,
        addr.country_code?.toUpperCase(),
      ]
        .map((p) => clean(p, 100))
        .filter(Boolean)
        .join(", ")
    : ""

  const orderData = {
    order_id: clean(o.id, 128),
    display_id: o.display_id == null ? null : clean(o.display_id, 32),
    placed_at: iso(o.created_at),
    currency: cur,
    total_minor: minorStr(o.total_minor),
    total: money(o.total_minor, cur),
    customer_name: clean(o.customer_name) || null,
    customer_email: clean(o.email, 254) || null,
    shipping_address: addressLine || null,
    items: o.items.slice(0, 100).map((i) => ({
      title: clean(i.title, 120),
      quantity: Math.max(0, Math.trunc(i.quantity)),
      ...(i.unit_price_minor !== undefined
        ? { unit_price_minor: minorStr(i.unit_price_minor) }
        : {}),
    })),
  }

  const payments = input.payments.slice(0, 20).map((p) => {
    const refunded = (p.refunds ?? []).reduce(
      (s, r) =>
        s +
        BigInt(
          typeof r.amount_minor === "bigint"
            ? r.amount_minor
            : Math.trunc(r.amount_minor)
        ),
      0n
    )
    return {
      payment_id: clean(p.id, 128),
      provider: clean(p.provider_id, 64) || null,
      amount_minor: minorStr(p.amount_minor),
      captured_at: iso(p.captured_at),
      refunded_minor: refunded.toString(),
      refunds: (p.refunds ?? []).slice(0, 20).map((r) => ({
        amount_minor: minorStr(r.amount_minor),
        created_at: iso(r.created_at),
      })),
    }
  })
  if (!payments.length) gaps.push("payment:missing")

  let invoiceStatus: SectionStatus
  let invoiceData: Record<string, unknown> | null = null
  if (input.invoice === undefined) {
    invoiceStatus = "not_available"
    gaps.push("invoice:not_available")
  } else if (input.invoice === null) {
    invoiceStatus = "missing"
    gaps.push("invoice:missing")
  } else {
    invoiceStatus = "ok"
    invoiceData = {
      number: clean(input.invoice.number, 64),
      issued_at: iso(input.invoice.issued_at),
      total_minor: minorStr(input.invoice.total_minor),
      total: money(input.invoice.total_minor, input.invoice.currency_code),
    }
  }

  const shipments = input.shipments.slice(0, 20).map((s) => {
    const events = [...s.events]
      .filter((e) => e.applied !== false)
      .sort((a, b) =>
        String(iso(a.observed_at)).localeCompare(String(iso(b.observed_at)))
      )
      .slice(0, 50)
      .map((e) => ({
        status: clean(e.status, 32),
        source: clean(e.source, 16) || null,
        observed_at: iso(e.observed_at),
      }))
    const shippedAt =
      events.find((e) => TRANSIT.has(e.status))?.observed_at ?? null
    return {
      shipment_id: clean(s.id, 128),
      carrier: clean(s.carrier_code, 64) || null,
      tracking_number: clean(s.tracking_number, 64) || null,
      status: clean(s.status, 32),
      shipped_at: shippedAt,
      delivered_at: iso(s.delivered_at),
      events,
    }
  })
  if (!shipments.length) gaps.push("shipping:missing")
  else if (!shipments.some((s) => s.tracking_number))
    gaps.push("shipping:no_tracking_number")

  const delivered = shipments.filter(
    (s) => s.status === "delivered" && s.delivered_at
  )
  let deliveryData: Record<string, unknown> | null = null
  if (delivered.length) {
    const d = delivered[0]
    const evt = d.events.find((e) => e.status === "delivered")
    deliveryData = {
      shipment_id: d.shipment_id,
      carrier: d.carrier,
      tracking_number: d.tracking_number,
      delivered_at: d.delivered_at,
      reported_by: evt?.source ?? null,
      all_shipments_delivered: delivered.length === shipments.length,
    }
  } else {
    gaps.push("delivery_proof:missing")
  }

  const comms = input.comms
    .slice(0, 50)
    .map((c) => ({
      template: clean(c.template, 64),
      status: clean(c.status, 16),
      sent_at: iso(c.sent_at),
    }))
    .sort((a, b) => String(a.sent_at).localeCompare(String(b.sent_at)))
  if (!comms.some((c) => c.status === "sent"))
    gaps.push("customer_comms:missing")

  let termsStatus: SectionStatus
  let termsData: Record<string, unknown> | null = null
  if (input.terms === undefined) {
    termsStatus = "not_available"
    gaps.push("terms_acceptance:not_available")
  } else if (input.terms === null) {
    termsStatus = "missing"
    gaps.push("terms_acceptance:missing")
  } else {
    termsStatus = "ok"
    termsData = {
      version: clean(input.terms.version, 64),
      accepted_at: iso(input.terms.accepted_at),
      method: clean(input.terms.method, 64) || null,
      locale: clean(input.terms.locale, 16) || null,
    }
    // B138-03 stamps "unversioned" when TERMS_VERSION is unset: the record
    // is real, but which text was shown must be shown by hand.
    if (termsData.version === "unversioned")
      gaps.push("terms_acceptance:unversioned")
  }

  // Stripe evidence fields (text only; files are attached by hand).
  const se: Record<string, string> = {}
  const set = (k: string, v: string | null | undefined) => {
    if (v) se[k] = clean(v, 2000)
  }
  set(
    "product_description",
    orderData.items.map((i) => `${i.quantity} x ${i.title}`).join("; ")
  )
  set("customer_name", orderData.customer_name)
  set("customer_email_address", orderData.customer_email)
  set("shipping_address", orderData.shipping_address)
  const firstTracked = shipments.find((s) => s.tracking_number)
  set("shipping_carrier", firstTracked?.carrier ?? shipments[0]?.carrier)
  set(
    "shipping_tracking_number",
    shipments
      .map((s) => s.tracking_number)
      .filter(Boolean)
      .join(", ")
  )
  set("shipping_date", (firstTracked ?? shipments[0])?.shipped_at?.slice(0, 10))
  set("refund_policy", input.policy_urls?.refund)
  set("shipping_documentation", input.policy_urls?.shipping)
  set("terms_disclosure", input.policy_urls?.terms)
  set(
    "customer_communication",
    comms
      .filter((c) => c.status === "sent")
      .map((c) => `${c.sent_at ?? "?"} ${c.template}`)
      .join("; ")
  )
  set(
    "uncategorized_text",
    [
      `Order ${orderData.display_id ?? orderData.order_id} placed ${orderData.placed_at ?? "?"}, total ${orderData.total}.`,
      invoiceData
        ? `Invoice ${invoiceData.number} issued ${invoiceData.issued_at}.`
        : "",
      deliveryData
        ? `Delivered ${deliveryData.delivered_at} (${deliveryData.carrier ?? "carrier"} ${deliveryData.tracking_number ?? ""}).`
        : "",
      termsData
        ? `Terms ${termsData.version} accepted ${termsData.accepted_at}${termsData.locale ? ` (${termsData.locale})` : ""}.`
        : "",
    ]
      .filter(Boolean)
      .join(" ")
  )

  return {
    schema: EVIDENCE_SCHEMA,
    generated_at: now.toISOString(),
    order_id: orderData.order_id,
    store_id: clean(o.store_id, 128),
    dispute: {
      id: input.dispute?.id ? clean(input.dispute.id, 128) : null,
      reason: input.dispute?.reason ? clean(input.dispute.reason, 64) : null,
      due_by: iso(input.dispute?.due_by ?? null),
    },
    sections: {
      order: { status: "ok", data: orderData },
      payment: { status: payments.length ? "ok" : "missing", data: payments },
      invoice: { status: invoiceStatus, data: invoiceData },
      shipping: {
        status: shipments.length ? "ok" : "missing",
        data: shipments,
      },
      delivery_proof: {
        status: deliveryData ? "ok" : "missing",
        data: deliveryData,
      },
      customer_comms: {
        status: comms.some((c) => c.status === "sent") ? "ok" : "missing",
        data: comms,
      },
      terms_acceptance: { status: termsStatus, data: termsData },
    },
    gaps,
    stripe_evidence: se,
  }
}

/** Plain-text rendering for the owner (one fact per line, no markup). */
export function renderEvidenceText(pack: EvidencePack): string {
  const L: string[] = []
  const o = pack.sections.order.data ?? {}
  L.push(`DISPUTE EVIDENCE PACK (${pack.schema})`)
  L.push(`Generated: ${pack.generated_at}`)
  L.push(
    `Order: ${o.display_id ?? pack.order_id} (${pack.order_id}), store ${pack.store_id}`
  )
  if (pack.dispute.id || pack.dispute.reason || pack.dispute.due_by)
    L.push(
      `Dispute: ${pack.dispute.id ?? "-"} reason=${pack.dispute.reason ?? "-"} respond_by=${pack.dispute.due_by ?? "-"}`
    )
  L.push("")
  L.push("== Order")
  L.push(`Placed: ${o.placed_at ?? "-"}  Total: ${o.total ?? "-"}`)
  L.push(`Customer: ${o.customer_name ?? "-"} <${o.customer_email ?? "-"}>`)
  L.push(`Ship to: ${o.shipping_address ?? "-"}`)
  for (const i of (o.items as { title: string; quantity: number }[]) ?? [])
    L.push(`  ${i.quantity} x ${i.title}`)
  L.push("")
  L.push(`== Payment (${pack.sections.payment.status})`)
  for (const p of pack.sections.payment.data)
    L.push(
      `  ${p.payment_id} ${p.provider ?? ""} amount_minor=${p.amount_minor} captured=${p.captured_at ?? "-"} refunded_minor=${p.refunded_minor}`
    )
  L.push("")
  L.push(`== Invoice (${pack.sections.invoice.status})`)
  const inv = pack.sections.invoice.data
  if (inv) L.push(`  ${inv.number} issued ${inv.issued_at} total ${inv.total}`)
  L.push("")
  L.push(`== Shipping (${pack.sections.shipping.status})`)
  for (const s of pack.sections.shipping.data) {
    L.push(
      `  ${s.carrier ?? "-"} ${s.tracking_number ?? "(no tracking number)"} status=${s.status} shipped=${s.shipped_at ?? "-"} delivered=${s.delivered_at ?? "-"}`
    )
    for (const e of s.events as {
      status: string
      source: string | null
      observed_at: string | null
    }[])
      L.push(`    ${e.observed_at ?? "-"} ${e.status} (${e.source ?? "-"})`)
  }
  L.push("")
  L.push(`== Delivery proof (${pack.sections.delivery_proof.status})`)
  const d = pack.sections.delivery_proof.data
  if (d)
    L.push(
      `  delivered ${d.delivered_at} reported by ${d.reported_by ?? "-"}; all shipments delivered: ${d.all_shipments_delivered ? "yes" : "no"}`
    )
  L.push("")
  L.push(`== Customer communication (${pack.sections.customer_comms.status})`)
  for (const c of pack.sections.customer_comms.data)
    L.push(`  ${c.sent_at ?? "-"} ${c.template} [${c.status}]`)
  L.push("")
  L.push(`== Terms acceptance (${pack.sections.terms_acceptance.status})`)
  const t = pack.sections.terms_acceptance.data
  if (t)
    L.push(
      `  version ${t.version} accepted ${t.accepted_at} via ${t.method ?? "-"} locale ${t.locale ?? "-"}`
    )
  L.push("")
  L.push("== Gaps (add by hand before submitting)")
  L.push(
    pack.gaps.length ? pack.gaps.map((g) => `  - ${g}`).join("\n") : "  none"
  )
  L.push("")
  L.push("== Stripe evidence fields")
  for (const [k, v] of Object.entries(pack.stripe_evidence))
    L.push(`${k}: ${v}`)
  return L.join("\n") + "\n"
}
