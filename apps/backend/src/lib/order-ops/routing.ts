/**
 * Deterministic supplier routing (docs/architecture/commerce-operations.md
 * section 4.2, frozen v1). Pure: no I/O, no clock (uses input.now), integer
 * money only. Never changes a variant or quantity and never substitutes.
 */
import { z } from "@medusajs/framework/zod"
import { assertMinor, divTrunc } from "../ops/money"

export const ROUTING_BLOCK_CODES = [
  "no_offer",
  "supplier_inactive",
  "quarantined",
  "out_of_stock",
  "stock_unknown",
  "stock_stale",
  "cost_unknown",
  "cost_currency_mismatch",
  "approved_cost_unknown",
  "cost_above_threshold",
  "destination_unsupported",
  "destination_unknown",
  "split_not_allowed",
] as const
export type RoutingBlockCode = (typeof ROUTING_BLOCK_CODES)[number]

const minor = z.number().int().safe().nonnegative()
const bp = z.number().int().min(0).max(1_000_000)
const isoDate = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), "invalid date")

export const routingInputSchema = z
  .object({
    order_id: z.string().min(1),
    store_id: z.string().min(1),
    destination_country: z.string().regex(/^[A-Z]{2}$/),
    currency: z.string().regex(/^[a-z]{3}$/),
    lines: z
      .array(
        z
          .object({
            order_line_id: z.string().min(1),
            variant_id: z.string().min(1),
            quantity: z.number().int().safe().positive().max(1000),
          })
          .strict()
      )
      .min(1),
    offers: z.array(
      z
        .object({
          variant_id: z.string().min(1),
          supplier_id: z.string().min(1),
          supplier_variant_ref: z.string().min(1),
          supplier_active: z.boolean(),
          link_quarantined: z.boolean(),
          sellable: z.enum(["in_stock", "out_of_stock", "unknown"]),
          stock_observed_at: isoDate.nullable(),
          cost_minor: minor.nullable(),
          cost_currency: z.string().nullable(),
          approved_cost_minor: minor.nullable(),
          cost_alert_threshold_bp: bp,
          ships_to: z.array(z.string()).nullable(),
          reliability_bp: bp.nullable(),
          preferred: z.boolean(),
        })
        .strict()
    ),
    rules: z
      .object({
        max_stock_age_s: z.number().int().safe().nonnegative(),
        allow_split: z.boolean(),
      })
      .strict(),
    now: isoDate,
  })
  .strict()

export type RoutingInput = z.infer<typeof routingInputSchema>
export type RoutingOffer = RoutingInput["offers"][number]
export type RoutingResult =
  | {
      status: "routed"
      groups: {
        supplier_id: string
        lines: {
          order_line_id: string
          supplier_variant_ref: string
          quantity: number
          expected_cost_minor: number
          currency: string
        }[]
      }[]
    }
  | {
      status: "blocked"
      reasons: { order_line_id: string; code: RoutingBlockCode }[]
    }

/** Fixed-order eligibility: index of the first failing check (0 based) and its code, or null when eligible. */
function firstFailure(
  o: RoutingOffer,
  input: RoutingInput
): { passed: number; code: RoutingBlockCode } | null {
  const fail = (passed: number, code: RoutingBlockCode) => ({ passed, code })
  if (!o.supplier_active) return fail(0, "supplier_inactive")
  if (o.link_quarantined) return fail(1, "quarantined")
  if (o.sellable === "out_of_stock") return fail(2, "out_of_stock")
  if (o.sellable === "unknown") return fail(2, "stock_unknown")
  const now = Date.parse(input.now)
  const observed =
    o.stock_observed_at === null ? Number.NaN : Date.parse(o.stock_observed_at)
  if (Number.isNaN(observed) || observed > now) return fail(3, "stock_unknown")
  if (now - observed > input.rules.max_stock_age_s * 1000)
    return fail(3, "stock_stale")
  if (o.cost_minor === null || o.cost_currency === null)
    return fail(4, "cost_unknown")
  if (o.cost_currency.toLowerCase() !== input.currency)
    return fail(5, "cost_currency_mismatch")
  if (o.approved_cost_minor === null || o.approved_cost_minor <= 0) {
    return fail(6, "approved_cost_unknown")
  }
  if (
    o.cost_minor > o.approved_cost_minor &&
    divTrunc(
      (o.cost_minor - o.approved_cost_minor) * 10000,
      o.approved_cost_minor
    ) > o.cost_alert_threshold_bp
  ) {
    return fail(7, "cost_above_threshold")
  }
  if (o.ships_to === null) return fail(8, "destination_unknown")
  if (!o.ships_to.some((c) => c.toUpperCase() === input.destination_country)) {
    return fail(8, "destination_unsupported")
  }
  return null
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** preferred first, cost asc, reliability desc (null last), supplier_id asc, supplier_variant_ref asc. */
function compareOffers(a: RoutingOffer, b: RoutingOffer): number {
  if (a.preferred !== b.preferred) return a.preferred ? -1 : 1
  if (a.cost_minor !== b.cost_minor)
    return (a.cost_minor as number) - (b.cost_minor as number)
  const ra = a.reliability_bp
  const rb = b.reliability_bp
  if (ra !== rb) {
    if (ra === null) return 1
    if (rb === null) return -1
    return rb - ra
  }
  return (
    cmp(a.supplier_id, b.supplier_id) ||
    cmp(a.supplier_variant_ref, b.supplier_variant_ref)
  )
}

/** Block code of a line with no eligible offer: the offer that passed most checks; ties by supplier_id, then ref. */
function blockCode(
  offers: RoutingOffer[],
  input: RoutingInput
): RoutingBlockCode {
  if (offers.length === 0) return "no_offer"
  let best: { o: RoutingOffer; passed: number; code: RoutingBlockCode } | null =
    null
  for (const o of offers) {
    const f = firstFailure(o, input) as {
      passed: number
      code: RoutingBlockCode
    }
    if (
      !best ||
      f.passed > best.passed ||
      (f.passed === best.passed &&
        (cmp(o.supplier_id, best.o.supplier_id) ||
          cmp(o.supplier_variant_ref, best.o.supplier_variant_ref)) < 0)
    ) {
      best = { o, passed: f.passed, code: f.code }
    }
  }
  return (best as { code: RoutingBlockCode }).code
}

type Pick = { line: RoutingInput["lines"][number]; offer: RoutingOffer }

const invalid = (message: string) =>
  Object.assign(new Error(`invalid_routing_input: ${message}`), {
    code: "invalid_routing_input" as const,
    status: 400,
  })

export function routeOrder(rawInput: RoutingInput): RoutingResult {
  const parsed = routingInputSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw invalid(
      parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")
    )
  }
  const input = parsed.data

  const perLine = input.lines.map((line) => {
    const offers = input.offers.filter((o) => o.variant_id === line.variant_id)
    const eligible = offers
      .filter((o) => firstFailure(o, input) === null)
      .sort(compareOffers)
    return { line, offers, eligible }
  })

  const failing = perLine.filter((l) => l.eligible.length === 0)
  if (failing.length > 0) {
    return {
      status: "blocked",
      reasons: failing.map((l) => ({
        order_line_id: l.line.order_line_id,
        code: blockCode(l.offers, input),
      })),
    }
  }

  let picks: Pick[]
  if (input.rules.allow_split) {
    picks = perLine.map((l) => ({ line: l.line, offer: l.eligible[0] }))
  } else {
    const suppliers = [
      ...new Set(perLine.flatMap((l) => l.eligible.map((o) => o.supplier_id))),
    ]
    type Candidate = {
      supplier_id: string
      picks: Pick[]
      total: number
      reliability: number | null
    }
    const candidates: Candidate[] = []
    for (const supplierId of suppliers) {
      const chosen: Pick[] = []
      for (const l of perLine) {
        const best = l.eligible.find((o) => o.supplier_id === supplierId)
        if (!best) break
        chosen.push({ line: l.line, offer: best })
      }
      if (chosen.length !== perLine.length) continue
      let total = 0
      let reliability: number | null = null
      for (const p of chosen) {
        total = assertMinor(total + expectedCost(p))
        const r = p.offer.reliability_bp
        if (r !== null && (reliability === null || r > reliability))
          reliability = r
      }
      candidates.push({
        supplier_id: supplierId,
        picks: chosen,
        total,
        reliability,
      })
    }
    if (candidates.length === 0) {
      return {
        status: "blocked",
        reasons: input.lines.map((l) => ({
          order_line_id: l.order_line_id,
          code: "split_not_allowed" as const,
        })),
      }
    }
    candidates.sort((a, b) => {
      if (a.total !== b.total) return a.total - b.total
      if (a.reliability !== b.reliability) {
        if (a.reliability === null) return 1
        if (b.reliability === null) return -1
        return b.reliability - a.reliability
      }
      return cmp(a.supplier_id, b.supplier_id)
    })
    picks = candidates[0].picks
  }

  const bySupplier = new Map<string, Pick[]>()
  for (const p of picks) {
    const list = bySupplier.get(p.offer.supplier_id) ?? []
    list.push(p)
    bySupplier.set(p.offer.supplier_id, list)
  }
  return {
    status: "routed",
    groups: [...bySupplier.keys()].sort(cmp).map((supplier_id) => ({
      supplier_id,
      lines: (bySupplier.get(supplier_id) as Pick[]).map((p) => ({
        order_line_id: p.line.order_line_id,
        supplier_variant_ref: p.offer.supplier_variant_ref,
        quantity: p.line.quantity,
        expected_cost_minor: expectedCost(p),
        currency: input.currency,
      })),
    })),
  }
}

function expectedCost(p: Pick): number {
  return assertMinor(
    (p.offer.cost_minor as number) * p.line.quantity,
    "expected_cost_minor"
  )
}
