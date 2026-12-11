import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../lib/checkout/constants"
import type { RoutingOffer } from "../../lib/order-ops/routing"
import { DEFAULT_PRICE_ALERT_THRESHOLD_BP } from "../../lib/supplier/sync/ports"
import { toCents } from "../../modules/stripe-checkout/money"
import { SUPPLIER_MODULE } from "../../modules/supplier"
import { SUPPLIER_CATALOGUE_MODULE } from "../../modules/supplier-catalogue"
import { SUPPLIER_OFFER_MODULE } from "../../modules/supplier-offer"

/**
 * Facts the supplier order workflow reads in the app container (contract
 * 4.4): the customer order with its lines and whether its payment is
 * verified, and the supplier offers for routing. Both are ports resolved
 * from the container, so integration can bind better sources; the defaults
 * below read Medusa and the PROMPT-004 supplier modules.
 */
export type OrderFacts = {
  order_id: string
  /** Store key (contract 2.3): the order's sales channel until store_profile is on main. */
  store_id: string | null
  currency: string
  destination_country: string | null
  lines: { order_line_id: string; variant_id: string; quantity: number }[]
  payment: { verified: boolean; reason: string }
}

export interface OrderFactsSource {
  read(order_id: string): Promise<OrderFacts | null>
}

export interface RoutingOfferSource {
  offersFor(variant_ids: string[]): Promise<RoutingOffer[]>
}

export const ORDER_FACTS_KEY = "acSupplierOrderFacts"
export const ROUTING_OFFERS_KEY = "acSupplierRoutingOffers"

type Resolver = { resolve: (key: string) => unknown }

function tryResolve<T>(
  container: Resolver,
  key: string,
  ok: (v: unknown) => v is T
): T | null {
  try {
    const v = container.resolve(key)
    return ok(v) ? v : null
  } catch {
    return null
  }
}

const hasFn =
  (name: string) =>
  (v: unknown): v is any =>
    !!v && typeof (v as Record<string, unknown>)[name] === "function"

export function resolveOrderFacts(container: Resolver): OrderFactsSource {
  return (
    tryResolve<OrderFactsSource>(container, ORDER_FACTS_KEY, hasFn("read")) ??
    medusaOrderFacts(container)
  )
}

export function resolveRoutingOffers(container: Resolver): RoutingOfferSource {
  return (
    tryResolve<RoutingOfferSource>(
      container,
      ROUTING_OFFERS_KEY,
      hasFn("offersFor")
    ) ?? medusaRoutingOffers(container)
  )
}

/** Routing rules from the environment (all optional). */
export function routingRules(
  env: Record<string, string | undefined> = process.env
) {
  const int = (name: string, fallback: number, min: number, max: number) => {
    const n = Number(env[name])
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback
  }
  return {
    max_stock_age_s: int(
      "SUPPLIER_ORDER_MAX_STOCK_AGE_S",
      86_400,
      60,
      30 * 86_400
    ),
    allow_split: env.SUPPLIER_ORDER_ALLOW_SPLIT !== "false",
    cost_alert_threshold_bp: int(
      "SUPPLIER_ORDER_COST_ALERT_BP",
      DEFAULT_PRICE_ALERT_THRESHOLD_BP,
      0,
      10_000
    ),
  }
}

// ----- payment -----------------------------------------------------------------------

function cents(v: unknown): number {
  if (v === null || v === undefined) return 0
  const raw =
    typeof v === "object" && "numeric" in (v as object)
      ? (v as { numeric: unknown }).numeric
      : v
  return toCents(raw as never)
}

/**
 * Payment precondition (contract 4.4): a cancelled order is refused
 * (`order_cancelled`); otherwise payments of our Stripe provider with
 * `captured_at` set, not cancelled; captured total minus refunded total must
 * be at least the order total. Medusa records refunds only once made, so a
 * refund in flight cannot be seen here; the refund package (wave 2) adds the
 * pending-refund check. Amounts are compared in integer cents.
 */
export function paymentVerdict(order: any): {
  verified: boolean
  reason: string
} {
  let total: number
  try {
    total = cents(order?.total)
  } catch {
    return { verified: false, reason: "order_total_unreadable" }
  }
  if (order?.status === "canceled" || order?.canceled_at)
    return { verified: false, reason: "order_cancelled" }
  if (!(total > 0)) return { verified: false, reason: "order_total_missing" }
  let captured = 0
  let refunded = 0
  try {
    for (const pc of order?.payment_collections ?? []) {
      for (const p of pc?.payments ?? []) {
        if (
          p?.provider_id !== STRIPE_CHECKOUT_PROVIDER_ID ||
          !p?.captured_at ||
          p?.canceled_at
        )
          continue
        for (const c of p.captures ?? []) captured += cents(c?.amount)
        for (const r of p.refunds ?? []) refunded += cents(r?.amount)
      }
    }
  } catch {
    return { verified: false, reason: "payment_unreadable" }
  }
  if (captured <= 0) return { verified: false, reason: "not_captured" }
  if (captured - refunded < total)
    return { verified: false, reason: "captured_below_total" }
  return { verified: true, reason: "captured" }
}

export function medusaOrderFacts(container: Resolver): OrderFactsSource {
  return {
    async read(order_id) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
        graph(q: unknown): Promise<{ data: any[] }>
      }
      const { data } = await query.graph({
        entity: "order",
        fields: [
          "id",
          "status",
          "canceled_at",
          "currency_code",
          "sales_channel_id",
          "total",
          "shipping_address.country_code",
          "items.id",
          "items.variant_id",
          "items.quantity",
          "payment_collections.payments.provider_id",
          "payment_collections.payments.captured_at",
          "payment_collections.payments.canceled_at",
          "payment_collections.payments.captures.amount",
          "payment_collections.payments.refunds.amount",
        ],
        filters: { id: order_id },
      })
      const o = data[0]
      if (!o) return null
      const country = o.shipping_address?.country_code
      return {
        order_id: o.id,
        store_id: o.sales_channel_id ?? null,
        currency: String(o.currency_code ?? "").toLowerCase(),
        destination_country:
          typeof country === "string" && /^[a-z]{2}$/i.test(country)
            ? country.toUpperCase()
            : null,
        lines: (o.items ?? [])
          .filter((i: any) => i?.variant_id)
          .map((i: any) => ({
            order_line_id: i.id,
            variant_id: i.variant_id,
            quantity: Number(i.quantity),
          })),
        payment: paymentVerdict(o),
      }
    },
  }
}

// ----- routing offers ----------------------------------------------------------------

const SELLABLE: Record<string, RoutingOffer["sellable"]> = {
  in_stock: "in_stock",
  out_of_stock: "out_of_stock",
  backordered: "out_of_stock",
  preorder: "out_of_stock",
  discontinued: "out_of_stock",
}

function minorOf(v: unknown): number | null {
  if (typeof v !== "string" || !/^(0|[1-9][0-9]{0,15})$/.test(v)) return null
  const n = Number(v)
  return Number.isSafeInteger(n) ? n : null
}

function quarantined(q: unknown): boolean {
  if (q === null || q === undefined) return false
  if (Array.isArray(q)) return q.length > 0
  if (typeof q === "object") return Object.keys(q as object).length > 0
  return true
}

/** A stale observation is reported with an epoch timestamp, so routing answers `stock_stale`. */
const STALE_OBSERVED_AT = "1970-01-01T00:00:00.000Z"

/**
 * Maps one supplier offer to the routing contract (4.2). Interpretations,
 * agreed with the programme lead: ships_to = the supplier's markets;
 * reliability unknown (null) and no preferred supplier until those are
 * stored; approved cost = the operator-accepted cost baseline in the same
 * currency; a stale stock flag reads as `stock_stale`.
 */
export function toRoutingOffer(
  link: any,
  productLink: any,
  offer: any,
  supplier: any,
  threshold_bp: number
): RoutingOffer {
  const costCurrency =
    typeof offer?.cost_currency === "string"
      ? offer.cost_currency.toLowerCase()
      : null
  const cost =
    offer?.cost_status === "valid" ? minorOf(offer?.cost_amount_minor) : null
  const baselineCurrency =
    typeof offer?.cost_baseline_currency === "string"
      ? offer.cost_baseline_currency.toLowerCase()
      : null
  const observed = offer?.stock_observed_at
    ? new Date(offer.stock_observed_at).toISOString()
    : null
  const markets: unknown = supplier?.markets
  return {
    variant_id: link.variant_id,
    supplier_id: link.supplier_id,
    supplier_variant_ref: link.external_variant_id,
    supplier_active: supplier?.status === "active",
    link_quarantined: quarantined(productLink?.quarantine),
    sellable: SELLABLE[offer?.stock_state ?? ""] ?? "unknown",
    stock_observed_at:
      offer?.stock_stale && observed ? STALE_OBSERVED_AT : observed,
    cost_minor: cost !== null && costCurrency ? cost : null,
    cost_currency: cost !== null ? costCurrency : null,
    approved_cost_minor:
      baselineCurrency && baselineCurrency === costCurrency
        ? minorOf(offer?.cost_baseline_amount_minor)
        : null,
    cost_alert_threshold_bp: threshold_bp,
    ships_to:
      Array.isArray(markets) && markets.every((m) => typeof m === "string")
        ? (markets as string[]).map((m) => m.toUpperCase())
        : null,
    reliability_bp: null,
    preferred: false,
  }
}

export function medusaRoutingOffers(container: Resolver): RoutingOfferSource {
  return {
    async offersFor(variant_ids) {
      if (variant_ids.length === 0) return []
      const catalogue = container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
      const offersModule = container.resolve(SUPPLIER_OFFER_MODULE) as any
      const suppliersModule = container.resolve(SUPPLIER_MODULE) as any
      const links: any[] = await catalogue.listSupplierVariantLinks(
        { variant_id: variant_ids },
        { take: 1000 }
      )
      if (links.length === 0) return []
      const productLinks: any[] = await catalogue.listSupplierProductLinks(
        { id: [...new Set(links.map((l) => l.link_id))] },
        { take: 1000 }
      )
      const offers: any[] = await offersModule.listSupplierOffers(
        {
          external_variant_id: [
            ...new Set(links.map((l) => l.external_variant_id)),
          ],
        },
        { take: 1000 }
      )
      const suppliers: any[] = await suppliersModule.listSuppliers(
        { id: [...new Set(links.map((l) => l.supplier_id))] },
        { take: 1000 }
      )
      const { cost_alert_threshold_bp } = routingRules()
      return links.map((link) =>
        toRoutingOffer(
          link,
          productLinks.find((p) => p.id === link.link_id),
          offers.find(
            (o) =>
              o.supplier_id === link.supplier_id &&
              o.external_variant_id === link.external_variant_id
          ),
          suppliers.find((s) => s.id === link.supplier_id),
          cost_alert_threshold_bp
        )
      )
    },
  }
}
