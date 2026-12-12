import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  chargedVatBp,
  minorOf,
  shippingMethodsOf,
} from "../../../../../lib/analytics/read"
import {
  REFUND_SPLIT_RULE,
  splitOrderRefund,
  type RefundSplitLine,
} from "../../../../../lib/analytics/rules"
import { parse } from "../../lifecycle/shared"
import {
  analytics,
  orderRefundBody,
  requireStore,
  requireUser,
  sendError,
} from "../shared"

/** What the split needs from the order; no address, email or customer. */
export const ORDER_REFUND_FIELDS = [
  "id",
  "sales_channel_id",
  "currency_code",
  // An order-level total must be asked for, or query.graph returns no
  // `items.total` (seen on a real database by AG-008-04).
  "total",
  "items.id",
  "items.total",
  // An untaxed line (no tax line) is split at 0 % only when its tax total
  // reads as 0 (4.7.1); otherwise its data is inconsistent.
  "items.tax_total",
  "items.tax_lines.rate",
  // 4.7.2: shipping refunds, capped by the shipping the customer paid.
  "shipping_total",
  "shipping_methods.id",
  "shipping_methods.total",
  "shipping_methods.tax_total",
  "shipping_methods.tax_lines.rate",
]

type Order = {
  id: string
  sales_channel_id?: string | null
  currency_code?: string | null
  shipping_total?: unknown
  shipping_methods?: {
    id: string
    total?: unknown
    tax_total?: unknown
    tax_lines?: { rate?: unknown }[] | null
  }[]
  items?: {
    id: string
    total?: unknown
    tax_total?: unknown
    tax_lines?: { rate?: unknown }[] | null
  }[]
}

/**
 * The order's lines as the split needs them, or null when the order cannot
 * be split (not EUR, no lines, a line total that is missing or not an
 * amount, or a line whose tax data is unreadable or inconsistent). Untaxed
 * lines split at 0 %. Pure.
 */
export function refundLinesOf(order: Order): RefundSplitLine[] | null {
  if (String(order.currency_code ?? "").toLowerCase() !== "eur") return null
  const items = order.items ?? []
  if (items.length === 0) return null
  const lines: RefundSplitLine[] = []
  for (const i of items) {
    const total = minorOf(i?.total)
    if (!i?.id || total === null) return null
    const vat_bp = chargedVatBp(i)
    if (vat_bp === null) return null
    lines.push({ line_id: i.id, total, vat_bp })
  }
  return lines
}

/**
 * The order's shipping methods as the split needs them (each method is a
 * "line" of `refund-split-v1`), or null when they cannot be read. Pure.
 */
export function shippingLinesOf(order: Order): RefundSplitLine[] | null {
  const methods = shippingMethodsOf(order)
  return methods
    ? methods.map((m) => ({
        line_id: m.method_id,
        total: m.total,
        vat_bp: m.vat_bp,
      }))
    : null
}

/**
 * POST /admin/ac/measurement/order-refunds: the order's cumulative refund
 * on its lines, VAT included, as one number. The server splits it over the
 * lines by `refund-split-v1` (commerce-operations.md 4.7.1) and appends one
 * `refund_minor` entry (without VAT) per line in one transaction, so the
 * line entries add up to the refund without any operator choice. A person's
 * statement: signed-in admin users only, recorded as `entered_by`.
 *
 * 404 `order_not_found` (unknown or another store's order), 409
 * `order_not_measurable` (not EUR, a line without a readable total, or a
 * line with unreadable or inconsistent tax data; an untaxed line is 0 %),
 * 400 `refund_exceeds_lines` (more than the line totals; shipping is not a
 * line).
 *
 * Shipping (4.7.2, PROPOSED): `shipping_refund_minor` is the order's
 * cumulative shipping refund, VAT included. It is split over the shipping
 * methods by the same rule (one `refund_minor` entry per method, keyed by
 * the method ID) in the same transaction. 400 `refund_exceeds_shipping`
 * above the shipping the customer paid; 409 `order_not_measurable` when the
 * shipping methods cannot be read. Omitted: the shipping refund stays.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const body = parse(orderRefundBody, req.body, res)
  if (!body) return
  try {
    if (!(await requireStore(req, res, body.store_id))) return
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as any
    const { data } = await query.graph({
      entity: "order",
      fields: ORDER_REFUND_FIELDS,
      filters: { id: body.order_id },
    })
    const order = (data as Order[])[0]
    if (!order || order.sales_channel_id !== body.store_id) {
      res
        .status(404)
        .json({ code: "order_not_found", message: "order not found" })
      return
    }
    const lines = refundLinesOf(order)
    if (!lines) {
      res.status(409).json({
        code: "order_not_measurable",
        message:
          "the order is not in EUR or a line has no readable total or consistent VAT data",
      })
      return
    }
    const sum = lines.reduce((a, l) => a + BigInt(l.total), 0n)
    if (BigInt(body.gross_refund_minor) > sum) {
      res.status(400).json({
        code: "refund_exceeds_lines",
        message: "the refund is larger than the order's line totals",
      })
      return
    }
    // A shipping change restates both amounts it was made against, so a
    // stale line refund can never be lowered unnoticed (IR-W2-86 L1).
    if (
      body.shipping_refund_minor !== undefined &&
      (body.expected_previous_gross_minor === undefined ||
        body.expected_previous_shipping_minor === undefined)
    ) {
      res.status(400).json({
        code: "shipping_refund_needs_preconditions",
        message:
          "a shipping refund needs expected_previous_gross_minor and expected_previous_shipping_minor",
      })
      return
    }
    let ship_split: ReturnType<typeof splitOrderRefund> = []
    if (body.shipping_refund_minor !== undefined) {
      const methods = shippingLinesOf(order)
      if (!methods) {
        res.status(409).json({
          code: "order_not_measurable",
          message:
            "the order's shipping methods have no readable total or consistent VAT data",
        })
        return
      }
      const paid = methods.reduce((a, m) => a + BigInt(m.total), 0n)
      if (BigInt(body.shipping_refund_minor) > paid) {
        res.status(400).json({
          code: "refund_exceeds_shipping",
          message:
            "the shipping refund is larger than the shipping the customer paid",
        })
        return
      }
      if (methods.length > 0)
        ship_split = splitOrderRefund(body.shipping_refund_minor, methods)
    }
    const split = splitOrderRefund(body.gross_refund_minor, lines)
    const out = await analytics(req).addOrderRefund({
      store_id: body.store_id,
      order_id: body.order_id,
      gross_refund_minor: body.gross_refund_minor,
      expected_previous_gross_minor: body.expected_previous_gross_minor ?? null,
      shipping_refund_minor: body.shipping_refund_minor ?? null,
      expected_previous_shipping_minor:
        body.expected_previous_shipping_minor ?? null,
      idempotency_key: body.idempotency_key,
      source_note_code: body.source_note_code,
      entered_by: user,
      entries: [...split, ...ship_split].map((s) => ({
        kind: "refund_minor" as const,
        store_id: body.store_id,
        order_id: body.order_id,
        order_line_id: s.line_id,
        value: s.excl_vat_minor,
        source_note_code: body.source_note_code,
        entered_by: user,
      })),
    })
    const refund = {
      ...out.refund,
      entered_at: out.refund.entered_at.toISOString(),
    }
    if (out.replayed) {
      // A replay writes nothing and answers with what was stored then.
      res.status(200).json({ rule: REFUND_SPLIT_RULE, replayed: true, refund })
      return
    }
    res.status(201).json({
      rule: REFUND_SPLIT_RULE,
      replayed: false,
      refund,
      gross_refund_minor: body.gross_refund_minor,
      lines: split,
      ...(body.shipping_refund_minor !== undefined
        ? {
            shipping_refund_minor: body.shipping_refund_minor,
            shipping: ship_split,
          }
        : {}),
      entries: out.entries.map((e) => ({
        ...e,
        entered_at: e.entered_at.toISOString(),
      })),
    })
  } catch (e) {
    sendError(res, e)
  }
}
