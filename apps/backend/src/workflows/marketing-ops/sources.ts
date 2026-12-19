import { appendFileSync } from "node:fs"
import { acEnvironment } from "../../lib/ops/governance-port"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createMockAdapter,
  MOCK_CHANNELS,
  type MockChannel,
} from "../../lib/marketing-channels/mock"
import type { MarketingChannelAdapter } from "../../lib/marketing-channels/types"
import type { ProductFacts } from "../../lib/marketing-ops/claims"
import type { VerifiedOrder } from "../../lib/marketing-ops/attribution"
import type { ValidationFacts } from "../../lib/marketing-ops/plan"
import { toCents } from "../../modules/stripe-checkout/money"
import { PRODUCT_VALIDATION_MODULE } from "../../modules/product-validation"
import { paymentVerdict } from "../supplier-orders/sources"

/**
 * Facts and adapters the marketing workflows use in the app container. Each
 * is a port resolved from the container, so integration (or a test) can bind
 * a better source; the defaults read the product validation module, Medusa
 * products and orders, and a process-wide set of mock channel adapters.
 * Nothing here reaches a provider: there is no live adapter in this
 * programme (contract 8.1).
 */

type Resolver = { resolve: (key: string) => unknown }

export const MARKETING_VALIDATION_FACTS_KEY = "acMarketingValidationFacts"
export const MARKETING_PRODUCT_FACTS_KEY = "acMarketingProductFacts"
export const MARKETING_ORDER_FACTS_KEY = "acMarketingOrderFacts"
export const MARKETING_ADAPTERS_KEY = "acMarketingAdapters"
export const MARKETING_MAILER_KEY = "acMarketingMailer"
export const MARKETING_CLOCK_KEY = "acMarketingClock"

/** Clock of the marketing workflows (tests bind a fixed one); default: the system clock. */
export function resolveClock(c: Resolver): { now(): Date } {
  return (
    tryResolve<{ now(): Date }>(c, MARKETING_CLOCK_KEY, "now") ?? {
      now: () => new Date(),
    }
  )
}

export interface ValidationFactsSource {
  read(link_id: string, store_id: string): Promise<ValidationFacts | null>
}
export interface ProductFactsSource {
  read(product_id: string): Promise<ProductFacts | null>
}
export interface MarketingOrderFactsSource {
  read(order_ids: string[]): Promise<Map<string, VerifiedOrder | null>>
}
export interface AdapterRegistry {
  get(adapter_id: string): MarketingChannelAdapter | null
  /** True when the adapter guarantees lookup by idempotency key (reconciliation can conclude "not received"). */
  keyLookupGuaranteed(adapter_id: string): boolean
}
/** Marketing mail is mock only: the message holds a subject key and a template, never an address. */
export type MockMail = {
  store_id: string
  subject_key: string
  template: "double_opt_in" | "campaign"
  campaign_id?: string
  /** The double opt-in token travels only in the mail, never back to the caller (SEC-W2-02). */
  confirmation_token?: string
  kind: "mock"
}
export interface MarketingMailer {
  readonly kind: "mock"
  send(mail: MockMail): Promise<void>
}

function tryResolve<T>(c: Resolver, key: string, fn: string): T | null {
  try {
    const v = c.resolve(key) as Record<string, unknown> | null
    return v && typeof v[fn] === "function" ? (v as T) : null
  } catch {
    return null
  }
}

// ----- adapters ------------------------------------------------------------------

/** One in-memory mock adapter per channel for the process (simulation only). */
class MockAdapterRegistry implements AdapterRegistry {
  private readonly adapters = new Map<string, MarketingChannelAdapter>()
  constructor() {
    for (const ch of MOCK_CHANNELS) {
      const a = createMockAdapter(ch as MockChannel)
      this.adapters.set(a.id, a)
    }
  }
  get(adapter_id: string) {
    return this.adapters.get(adapter_id) ?? null
  }
  keyLookupGuaranteed(adapter_id: string) {
    return this.adapters.get(adapter_id)?.kind === "mock"
  }
}
let processRegistry: MockAdapterRegistry | null = null
export function resolveAdapters(c: Resolver): AdapterRegistry {
  return (
    tryResolve<AdapterRegistry>(c, MARKETING_ADAPTERS_KEY, "get") ??
    (processRegistry ??= new MockAdapterRegistry())
  )
}
export const defaultAdapterId = (channel: string) => `mock_${channel}`

// ----- mailer --------------------------------------------------------------------

/**
 * Local mail catcher for browser e2e only (AG-016-04): the mock outbox is in
 * process memory, so a test that drives a running server cannot read the
 * double opt-in token. Only with AC_E2E_FIXTURES=1, AC_ENVIRONMENT=test and
 * MARKETING_MAIL_CATCHER_FILE set (NODE_ENV cannot be part of the gate:
 * `medusa start` itself sets production) every mock mail is also appended to
 * that file as one JSON line (subject key and token, never an address).
 * A write failure is logged and never fails the signup.
 */
export function catchMail(mail: MockMail) {
  const file = process.env.MARKETING_MAIL_CATCHER_FILE
  if (
    !file ||
    process.env.AC_E2E_FIXTURES !== "1" ||
    acEnvironment() !== "test"
  )
    return
  try {
    appendFileSync(file, JSON.stringify(mail) + "\n")
  } catch {
    console.warn("[marketing-ops] mail catcher could not write its file")
  }
}

export class MockMailOutbox implements MarketingMailer {
  readonly kind = "mock" as const
  readonly sent: MockMail[] = []
  async send(mail: MockMail) {
    this.sent.push({ ...mail, kind: "mock" })
    catchMail(mail)
    if (this.sent.length > 10_000)
      this.sent.splice(0, this.sent.length - 10_000)
  }
}
let processOutbox: MockMailOutbox | null = null
export function resolveMailer(c: Resolver): MarketingMailer {
  const bound = tryResolve<MarketingMailer>(c, MARKETING_MAILER_KEY, "send")
  // Only a mock mailer may be bound in this programme.
  if (bound && bound.kind === "mock") return bound
  return (processOutbox ??= new MockMailOutbox())
}

// ----- validation facts ------------------------------------------------------------

type ValidationService = {
  latestFinishedRun(link_id: string, store_id: string | null): Promise<any>
  getRun(run_id: string): Promise<any>
}

export function resolveValidationFacts(c: Resolver): ValidationFactsSource {
  return (
    tryResolve<ValidationFactsSource>(
      c,
      MARKETING_VALIDATION_FACTS_KEY,
      "read"
    ) ?? {
      async read(link_id, store_id) {
        const svc = c.resolve(PRODUCT_VALIDATION_MODULE) as ValidationService
        const run = await svc.latestFinishedRun(link_id, store_id)
        if (!run) return null
        const full = await svc.getRun(run.id)
        const margin = (full.results ?? []).find(
          (r: any) => r.check_id === "commercial.margin"
        )
        const pairs = Array.isArray(margin?.details?.pairs)
          ? margin.details.pairs
          : []
        return {
          run_id: run.id,
          link_id: run.link_id,
          product_id: run.product_id,
          store_id: run.store_id ?? null,
          effective_status: run.effective_status,
          finished_at: run.finished_at
            ? new Date(run.finished_at).toISOString()
            : null,
          margin_pairs: pairs.map((p: any) => ({
            variant_id: String(p.variant_id),
            market: String(p.market),
            status: String(p.status),
            calculation: p.calculation
              ? {
                  net_price: String(p.calculation.net_price),
                  contribution: String(p.calculation.contribution),
                  margin_bp: String(p.calculation.margin_bp),
                }
              : null,
          })),
        }
      },
    }
  )
}

// ----- product facts -----------------------------------------------------------------

/** Facts a creative may state: only fields Medusa holds for the product. */
export function resolveProductFacts(c: Resolver): ProductFactsSource {
  return (
    tryResolve<ProductFactsSource>(c, MARKETING_PRODUCT_FACTS_KEY, "read") ?? {
      async read(product_id) {
        const svc = c.resolve(Modules.PRODUCT) as {
          listProducts(f: unknown, o: unknown): Promise<any[]>
        }
        const [p] = await svc.listProducts(
          { id: product_id },
          {
            take: 1,
            select: ["id", "title", "material", "origin_country", "weight"],
          }
        )
        if (!p) return null
        const facts: ProductFacts = {}
        if (typeof p.title === "string") facts.title = p.title
        if (typeof p.material === "string" && p.material)
          facts.material = p.material
        if (typeof p.origin_country === "string" && p.origin_country)
          facts.origin_country = p.origin_country.toLowerCase()
        if (
          p.weight !== null &&
          p.weight !== undefined &&
          Number.isSafeInteger(Number(p.weight))
        )
          facts.weight_g = Number(p.weight)
        return facts
      },
    }
  )
}

// ----- order facts ---------------------------------------------------------------------

function cents(v: unknown): number {
  if (v === null || v === undefined) return 0
  const raw =
    typeof v === "object" && "numeric" in (v as object)
      ? (v as { numeric: unknown }).numeric
      : v
  return toCents(raw as never)
}

/**
 * Verified paid orders, read when an attribution summary runs (PROMPT-008:
 * read records, never copy). Paid = the supplier-order payment precondition
 * (`paymentVerdict`: our provider captured at least the order total, net of
 * refunds). Net sales = item total minus item tax.
 */
export function resolveOrderFacts(c: Resolver): MarketingOrderFactsSource {
  return (
    tryResolve<MarketingOrderFactsSource>(
      c,
      MARKETING_ORDER_FACTS_KEY,
      "read"
    ) ?? {
      async read(order_ids) {
        const out = new Map<string, VerifiedOrder | null>()
        const ids = [...new Set(order_ids)]
        for (const id of ids) out.set(id, null)
        if (!ids.length) return out
        const query = c.resolve(ContainerRegistrationKeys.QUERY) as {
          graph(q: unknown): Promise<{ data: any[] }>
        }
        for (let i = 0; i < ids.length; i += 200) {
          const { data } = await query.graph({
            entity: "order",
            fields: [
              "id",
              "currency_code",
              "sales_channel_id",
              "total",
              "item_total",
              "item_tax_total",
              "payment_collections.payments.provider_id",
              "payment_collections.payments.captured_at",
              "payment_collections.payments.canceled_at",
              "payment_collections.payments.captures.amount",
              "payment_collections.payments.refunds.amount",
            ],
            filters: { id: ids.slice(i, i + 200) },
          })
          for (const o of data) {
            let net = 0
            try {
              net = cents(o.item_total) - cents(o.item_tax_total)
            } catch {
              net = 0
            }
            let refunded = false
            try {
              for (const pc of o.payment_collections ?? [])
                for (const p of pc?.payments ?? [])
                  for (const r of p?.refunds ?? [])
                    if (cents(r?.amount) > 0) refunded = true
            } catch {
              refunded = true // unreadable refunds: fail closed, never credited
            }
            out.set(o.id, {
              order_id: o.id,
              store_id: o.sales_channel_id ?? null,
              paid_verified: paymentVerdict(o).verified,
              ...(refunded ? { refunded: true } : {}),
              net_sales_minor: Math.max(0, net),
              currency: String(o.currency_code ?? "").toLowerCase(),
            })
          }
        }
        return out
      },
    }
  )
}
