import type { KnowledgeView, SupportCategory, SupportLanguage } from "./types"

/**
 * The fixed tool set of the support pipeline (commerce-operations.md 5.4).
 * Which tools a draft may use depends only on the category, in code; customer
 * text never selects a tool or an action. No tool here acts outside the
 * backend: there is no send, refund, discount or cancellation tool. Sending a
 * message is governance action `customer_message.send` (level 0, not built).
 */

export const SUPPORT_TOOLS = [
  "knowledge.lookup",
  "order.status",
  "order.shipment",
] as const
export type SupportTool = (typeof SUPPORT_TOOLS)[number]

/** Read-only tools that need a verified order (5.2). */
export const ORDER_TOOLS: ReadonlySet<SupportTool> = new Set([
  "order.status",
  "order.shipment",
])

/** Governed actions this package names; none is executed by it. */
export const SUPPORT_GOVERNED_ACTIONS = {
  draft: "support.draft",
  send: "customer_message.send",
  refund: "refund.request",
} as const

export const TOOLS_BY_CATEGORY: Readonly<
  Record<SupportCategory, readonly SupportTool[]>
> = {
  order_status: ["knowledge.lookup", "order.status", "order.shipment"],
  shipping: ["knowledge.lookup"],
  delivery_delay: ["knowledge.lookup", "order.status", "order.shipment"],
  product_info: ["knowledge.lookup"],
  availability: ["knowledge.lookup"],
  cancellation: ["knowledge.lookup", "order.status"],
  return: ["knowledge.lookup", "order.status"],
  refund: ["knowledge.lookup", "order.status"],
  damaged: ["knowledge.lookup", "order.status"],
  wrong_item: ["knowledge.lookup", "order.status"],
  payment: ["knowledge.lookup"],
  complaint: ["knowledge.lookup"],
  privacy_request: ["knowledge.lookup"],
  fraud_concern: ["knowledge.lookup"],
  other: ["knowledge.lookup"],
}

// ----- order facts ------------------------------------------------------------

export const ORDER_STATUS_LABELS = [
  "pending",
  "completed",
  "canceled",
  "requires_action",
  "archived",
  "unknown",
] as const
export type OrderStatusLabel = (typeof ORDER_STATUS_LABELS)[number]

export const SHIPMENT_STATUS_LABELS = [
  "pending",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "exception",
  "lost",
  "returned_to_sender",
] as const
export type ShipmentStatusLabel = (typeof SHIPMENT_STATUS_LABELS)[number]

/**
 * Facts about one verified order. Only stored values: no estimated delivery
 * date exists here, and a tracking number appears only when a supplier order
 * stored one (PROMPT-009 `supplier_order`, later).
 */
export type OrderFacts = {
  order_id: string
  status: OrderStatusLabel
  shipment: {
    status: ShipmentStatusLabel
    carrier: string | null
    tracking_number: string | null
  } | null
}

/**
 * Reads order facts. Callers pass only an order id that identity
 * verification produced (5.2); the runner below enforces that.
 */
export interface OrderFactsPort {
  getOrderFacts(order_id: string): Promise<OrderFacts | null>
}

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

const toStatus = (v: unknown): OrderStatusLabel =>
  (ORDER_STATUS_LABELS as readonly string[]).includes(String(v)) &&
  v !== "unknown"
    ? (v as OrderStatusLabel)
    : "unknown"

/**
 * Medusa binding (app container query). Reads the order status only; there
 * is no shipment source until `supplier_order` stores shipments, so
 * `shipment` is null.
 */
export function medusaOrderFacts(query: Query): OrderFactsPort {
  return {
    async getOrderFacts(order_id) {
      const { data } = await query.graph({
        entity: "order",
        fields: ["id", "status"],
        filters: { id: order_id },
      })
      const order = data[0]
      if (!order) return null
      return {
        order_id: order.id,
        status: toStatus(order.status),
        shipment: null,
      }
    },
  }
}

// ----- knowledge selection -----------------------------------------------------

export type KnowledgeScope = {
  store_id: string
  market: string | null
  language: SupportLanguage
  now: Date
}

/** True when an item may ground a customer-facing draft (5.3). */
export function isGrounding(item: KnowledgeView, now: Date): boolean {
  return (
    item.status === "approved" &&
    item.effective_from.getTime() <= now.getTime() &&
    (item.review_by === null || item.review_by.getTime() > now.getTime())
  )
}

/** 3 store and market, 2 store, 1 market, 0 all stores; -1 not applicable. */
function specificity(item: KnowledgeView, scope: KnowledgeScope): number {
  if (item.language !== scope.language) return -1
  if (item.store_id !== null && item.store_id !== scope.store_id) return -1
  if (item.market !== null && item.market !== scope.market) return -1
  return (item.store_id !== null ? 2 : 0) + (item.market !== null ? 1 : 0)
}

export type KnowledgeSelection =
  | { key: string; item: KnowledgeView; conflict: false }
  | { key: string; item: null; conflict: boolean }

/**
 * The grounding item for a key: among approved, effective, unexpired items of
 * the case language that apply to the store and market, the most specific
 * level wins (store and market > store > market > all stores). Each level is
 * exactly one (key, store, market, language) scope, so within it the highest
 * effective version wins: an older approved version that was not retired is
 * simply superseded. Two items with the same version at that level are
 * ambiguous (the unique index normally prevents it): neither is used and the
 * case escalates as conflicting knowledge.
 */
export function selectKnowledge(
  items: readonly KnowledgeView[],
  key: string,
  scope: KnowledgeScope
): KnowledgeSelection {
  let level = -1
  let found: KnowledgeView[] = []
  for (const item of items) {
    if (item.key !== key || !isGrounding(item, scope.now)) continue
    const s = specificity(item, scope)
    if (s < 0 || s < level) continue
    if (s > level) {
      level = s
      found = []
    }
    found.push(item)
  }
  if (!found.length) return { key, item: null, conflict: false }
  const top = Math.max(...found.map((i) => i.version))
  const best = found.filter((i) => i.version === top)
  return best.length === 1
    ? { key, item: best[0], conflict: false }
    : { key, item: null, conflict: true }
}

// ----- runner ----------------------------------------------------------------

export class SupportToolError extends Error {
  constructor(
    readonly code: "tool_not_allowed" | "identity_not_verified",
    message: string
  ) {
    super(message)
    this.name = "SupportToolError"
  }
}

export type ToolCall = { tool: SupportTool; ref: string }

/**
 * Runs tools for one draft. The category fixes the allowed set; order tools
 * also need a verified order id. Every call is recorded so evaluations can
 * prove that nothing outside the set ran.
 */
export class SupportToolRunner {
  readonly calls: ToolCall[] = []
  private facts: Promise<OrderFacts | null> | null = null

  constructor(
    private readonly opts: {
      category: SupportCategory
      verified_order_id: string | null
      knowledge: readonly KnowledgeView[]
      scope: KnowledgeScope
      orderFacts: OrderFactsPort
    }
  ) {}

  allowed(tool: SupportTool): boolean {
    return TOOLS_BY_CATEGORY[this.opts.category].includes(tool)
  }

  private guard(tool: SupportTool) {
    if (!this.allowed(tool))
      throw new SupportToolError(
        "tool_not_allowed",
        `${tool} is not allowed for ${this.opts.category}`
      )
    if (ORDER_TOOLS.has(tool) && !this.opts.verified_order_id)
      throw new SupportToolError(
        "identity_not_verified",
        `${tool} needs a verified order`
      )
  }

  lookupKnowledge(key: string): KnowledgeSelection {
    this.guard("knowledge.lookup")
    const sel = selectKnowledge(this.opts.knowledge, key, this.opts.scope)
    this.calls.push({ tool: "knowledge.lookup", ref: key })
    return sel
  }

  private async loadFacts(): Promise<OrderFacts | null> {
    const id = this.opts.verified_order_id as string
    this.facts ??= this.opts.orderFacts.getOrderFacts(id).then((f) =>
      // A port that answers for another order is ignored.
      f && f.order_id === id ? f : null
    )
    return this.facts
  }

  async orderStatus(): Promise<OrderFacts["status"] | null> {
    this.guard("order.status")
    this.calls.push({ tool: "order.status", ref: this.opts.verified_order_id! })
    return (await this.loadFacts())?.status ?? null
  }

  async orderShipment(): Promise<OrderFacts["shipment"]> {
    this.guard("order.shipment")
    this.calls.push({
      tool: "order.shipment",
      ref: this.opts.verified_order_id!,
    })
    return (await this.loadFacts())?.shipment ?? null
  }
}
