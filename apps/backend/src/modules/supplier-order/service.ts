import { createHash } from "node:crypto"
import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import { assertEventSafe, type AcEvent } from "../../lib/ops/events"
import type { Authorization } from "../../lib/ops/governance-port"
import type { ExceptionKind } from "../../lib/ops/exception-port"
import {
  COST_OVER_AUTHORIZED,
  costOverAuthorized,
} from "../../lib/supplier-orders/money-guards"
import type { RoutingResult } from "../../lib/order-ops/routing"
import {
  SHIPMENT,
  SUPPLIER_ORDER,
  type ShipmentStatus,
  type SupplierOrderStatus,
} from "../../lib/order-ops/states"
import {
  LIVE_CANCELLABLE,
  cancelPlan,
  type CancelOutcome,
} from "../../lib/supplier-orders/cancel"
import { checkTrackingUrl } from "../../lib/supplier-orders/carriers"
import { requestHash } from "../../lib/supplier-orders/hash"
import { MAX_MINOR } from "../../lib/supplier-orders/schemas"
import type {
  ConnectorKind,
  SupplierOrderAck,
  SupplierOrderRequest,
  SupplierOrderSnapshot,
} from "../../lib/supplier-orders/types"
import { SupplierOrderModuleError as Err } from "./errors"
import Shipment from "./models/shipment"
import ShipmentItem from "./models/shipment-item"
import ShipmentStatusEvent from "./models/shipment-status-event"
import SupplierOrder from "./models/supplier-order"
import SupplierOrderAuthorization from "./models/supplier-order-authorization"
import SupplierOrderItem from "./models/supplier-order-item"
import SupplierOrderSubmission from "./models/supplier-order-submission"
import SupplierOrderTransition from "./models/supplier-order-transition"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

export type Actor = { type: "admin" | "system" | "agent"; id: string }

/** Connector calls per supplier order before it goes to manual intervention (contract 4.4). */
export const MAX_SEND_ATTEMPTS = 3
/** A claim not turned into `sent` within this time is abandoned (becomes uncertain). */
export const DEFAULT_CLAIM_LEASE_MS = 120_000
/** Contract 4.4: "absent" is trusted only this long after the latest send. */
export const DEFAULT_RECONCILE_SETTLE_MS = 15 * 60_000
/** Backoff before attempt n+1 after a retryable not_sent attempt n: base * 2^(n-1). */
export const RETRY_BACKOFF_BASE_S = 30

const SOURCE = "supplier_order"
const LIVE_STATUSES_EXCLUDED = ["rejected", "cancelled"] as const

export type SupplierOrderRow = {
  id: string
  order_id: string
  store_id: string
  supplier_id: string
  generation: number
  connector_id: string
  connector_kind: ConnectorKind
  status: SupplierOrderStatus
  idempotency_key: string
  external_order_ref: string | null
  currency: string
  destination_country: string
  expected_cost_minor: number
  confirmed_cost_minor: number | null
  next_attempt_at: Date | null
  pending_exception: Record<string, unknown> | null
  created_at: Date
}

export type SupplierOrderItemRow = {
  id: string
  supplier_order_id: string
  order_line_id: string
  variant_id: string
  supplier_variant_ref: string
  quantity: number
  expected_cost_minor: number
}

export type SubmissionRow = {
  id: string
  supplier_order_id: string
  attempt: number
  state: "claimed" | "sent" | "accepted" | "rejected" | "uncertain" | "not_sent"
  claimed_by: string
  claimed_at: Date
  lease_until: Date
  request_hash: string
  governance_key: string
  sent_at: Date | null
  outcome_code: string | null
  finished_at: Date | null
}

export type ShipmentRow = {
  id: string
  supplier_order_id: string
  order_id: string
  store_id: string
  connector_kind: ConnectorKind
  external_shipment_ref: string | null
  carrier_code: string | null
  tracking_number: string | null
  tracking_url: string | null
  tracking_url_rejected: string | null
  status: ShipmentStatus
  source: "supplier" | "carrier" | "admin"
  estimated_delivery: Date | null
  estimated_delivery_source: string | null
  delivered_at: Date | null
  actor_type: Actor["type"]
  actor_id: string
}

/** An exception the caller (a workflow step) must open through the ExceptionPort. */
export type ExceptionRequest = {
  kind: ExceptionKind
  reason_code: string
  supplier_order_id: string
  order_id: string
  store_id: string
}

export type WithEvents<T> = T & {
  events: AcEvent[]
  exceptions: ExceptionRequest[]
}

export type SubmissionOutcome =
  | { kind: "accepted"; ack: SupplierOrderAck }
  | { kind: "rejected"; code: string }
  | { kind: "not_sent"; code: string; retryable: boolean }
  | { kind: "uncertain"; code: string }

export type ReconciliationResult =
  | { kind: "found"; snapshot: SupplierOrderSnapshot }
  | { kind: "absent" }
  | { kind: "unknown"; code: string }

export type RecordShipmentInput = {
  supplier_order_id: string
  store_id: string
  source: "supplier" | "carrier" | "admin"
  external_shipment_ref?: string | null
  carrier_code?: string | null
  tracking_number?: string | null
  tracking_url?: string | null
  status?: ShipmentStatus
  observed_at: string | Date
  estimated_delivery?: string | Date | null
  estimated_delivery_source?: string | null
  raw_code?: string | null
  items: { supplier_order_item_id: string; quantity: number }[]
  /** Required for source "admin": the admin user who typed the parcel in (audit). */
  actor?: Actor
}

export type RecordShipmentStatusInput = {
  store_id: string
  shipment_id?: string
  supplier_order_id?: string
  external_shipment_ref?: string
  status: ShipmentStatus
  source: "supplier" | "carrier" | "admin"
  observed_at: string | Date
  raw_code?: string | null
  estimated_delivery?: string | Date | null
  /** Required for source "admin": the admin user who recorded the status (audit). */
  actor?: Actor
}

// ----- mapping ------------------------------------------------------------------

const date = (v: unknown) => (v ? new Date(v as string) : null)
const json = (v: unknown) =>
  typeof v === "string" ? JSON.parse(v) : (v ?? null)

const toOrder = (r: any): SupplierOrderRow => ({
  id: r.id,
  order_id: r.order_id,
  store_id: r.store_id,
  supplier_id: r.supplier_id,
  generation: Number(r.generation),
  connector_id: r.connector_id,
  connector_kind: r.connector_kind,
  status: r.status,
  idempotency_key: r.idempotency_key,
  external_order_ref: r.external_order_ref ?? null,
  currency: r.currency,
  destination_country: r.destination_country,
  expected_cost_minor: Number(r.expected_cost_minor),
  confirmed_cost_minor:
    r.confirmed_cost_minor === null || r.confirmed_cost_minor === undefined
      ? null
      : Number(r.confirmed_cost_minor),
  next_attempt_at: date(r.next_attempt_at),
  pending_exception: json(r.pending_exception),
  created_at: new Date(r.created_at),
})
const toItem = (r: any): SupplierOrderItemRow => ({
  id: r.id,
  supplier_order_id: r.supplier_order_id,
  order_line_id: r.order_line_id,
  variant_id: r.variant_id,
  supplier_variant_ref: r.supplier_variant_ref,
  quantity: Number(r.quantity),
  expected_cost_minor: Number(r.expected_cost_minor),
})
const toSubmission = (r: any): SubmissionRow => ({
  id: r.id,
  supplier_order_id: r.supplier_order_id,
  attempt: Number(r.attempt),
  state: r.state,
  claimed_by: r.claimed_by,
  claimed_at: new Date(r.claimed_at),
  lease_until: new Date(r.lease_until),
  request_hash: r.request_hash,
  governance_key: r.governance_key,
  sent_at: date(r.sent_at),
  outcome_code: r.outcome_code ?? null,
  finished_at: date(r.finished_at),
})
const toShipment = (r: any): ShipmentRow => ({
  id: r.id,
  supplier_order_id: r.supplier_order_id,
  order_id: r.order_id,
  store_id: r.store_id,
  connector_kind: r.connector_kind,
  external_shipment_ref: r.external_shipment_ref ?? null,
  carrier_code: r.carrier_code ?? null,
  tracking_number: r.tracking_number ?? null,
  tracking_url: r.tracking_url ?? null,
  tracking_url_rejected: r.tracking_url_rejected ?? null,
  status: r.status,
  source: r.source,
  estimated_delivery: date(r.estimated_delivery),
  estimated_delivery_source: r.estimated_delivery_source ?? null,
  delivered_at: date(r.delivered_at),
  actor_type: r.actor_type ?? "system",
  actor_id: r.actor_id ?? SYSTEM.id,
})

// ----- validation ---------------------------------------------------------------

const ID = /^[A-Za-z0-9_-]{1,128}$/
const REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
const CODE = /^[a-z0-9_.-]{1,64}$/
const TRACKING_NUMBER = /^[A-Za-z0-9-]{4,64}$/

function id(v: unknown, label: string): string {
  if (typeof v !== "string" || !ID.test(v))
    throw new Err("invalid_request", 400, `${label} is invalid`)
  return v
}
function actorOf(a: Actor | undefined): Actor {
  if (!a || !["admin", "system", "agent"].includes(a.type))
    throw new Err("invalid_request", 400, "actor is invalid")
  id(a.id, "actor.id")
  return a
}
function minor(v: unknown, label: string): number {
  if (
    typeof v !== "number" ||
    !Number.isSafeInteger(v) ||
    v < 0 ||
    v > MAX_MINOR
  )
    throw new Err(
      "invalid_money",
      400,
      `${label} must be an integer of minor units up to ${MAX_MINOR}`
    )
  return v
}
function code(v: unknown, label: string): string {
  if (typeof v !== "string" || !CODE.test(v))
    throw new Err("invalid_request", 400, `${label} is invalid`)
  return v
}
function isoDate(v: unknown, label: string): Date {
  const d = v instanceof Date ? v : typeof v === "string" ? new Date(v) : null
  if (!d || Number.isNaN(d.getTime()))
    throw new Err("invalid_request", 400, `${label} is not a date`)
  return d
}
const notFound = () => new Err("not_found", 404, "supplier order not found")

/** Replaces a generated writer: always throws `write_forbidden`. */
const refuse = async (..._a: unknown[]): Promise<never> => {
  throw new Err(
    "write_forbidden",
    403,
    "supplier order rows are written only through the service"
  )
}

/**
 * Supplier order storage and submission safety (commerce-operations.md 4.4
 * and 4.5). This module never calls a connector, governance, Medusa or the
 * event bus: module services run in an isolated container. Workflow steps
 * (src/workflows/supplier-orders) call governance and connectors and pass
 * the results in; every write method returns the business events (to emit
 * after the commit) and the exceptions the step must open.
 *
 * Invariants:
 * - Every status change goes through SUPPLIER_ORDER.assertTransition and is
 *   stored as an append-only transition row, in the same transaction.
 * - At most one live submission (`claimed` or `sent`) per supplier order:
 *   row lock on the order, a conditional insert and a partial unique index.
 * - `sent` is committed before the connector is called. An expired `claimed`
 *   or `sent` submission is never reclaimed: it becomes `uncertain` and the
 *   order `submission_uncertain`, which only reconciliation can resolve.
 * - Every read and write is scoped by `store_id` in SQL; another store's id
 *   answers 404.
 * - The generated CRUD writers are disabled.
 */
class SupplierOrderModuleService extends MedusaService({
  SupplierOrder,
  SupplierOrderItem,
  SupplierOrderTransition,
  SupplierOrderSubmission,
  SupplierOrderAuthorization,
  Shipment,
  ShipmentItem,
  ShipmentStatusEvent,
}) {
  createSupplierOrders = refuse
  updateSupplierOrders = refuse
  deleteSupplierOrders = refuse
  softDeleteSupplierOrders = refuse
  restoreSupplierOrders = refuse
  createSupplierOrderItems = refuse
  updateSupplierOrderItems = refuse
  deleteSupplierOrderItems = refuse
  softDeleteSupplierOrderItems = refuse
  restoreSupplierOrderItems = refuse
  createSupplierOrderTransitions = refuse
  updateSupplierOrderTransitions = refuse
  deleteSupplierOrderTransitions = refuse
  softDeleteSupplierOrderTransitions = refuse
  restoreSupplierOrderTransitions = refuse
  createSupplierOrderSubmissions = refuse
  updateSupplierOrderSubmissions = refuse
  deleteSupplierOrderSubmissions = refuse
  softDeleteSupplierOrderSubmissions = refuse
  restoreSupplierOrderSubmissions = refuse
  createSupplierOrderAuthorizations = refuse
  updateSupplierOrderAuthorizations = refuse
  deleteSupplierOrderAuthorizations = refuse
  softDeleteSupplierOrderAuthorizations = refuse
  restoreSupplierOrderAuthorizations = refuse
  createShipments = refuse
  updateShipments = refuse
  deleteShipments = refuse
  softDeleteShipments = refuse
  restoreShipments = refuse
  createShipmentItems = refuse
  updateShipmentItems = refuse
  deleteShipmentItems = refuse
  softDeleteShipmentItems = refuse
  restoreShipmentItems = refuse
  createShipmentStatusEvents = refuse
  updateShipmentStatusEvents = refuse
  deleteShipmentStatusEvents = refuse
  softDeleteShipmentStatusEvents = refuse
  restoreShipmentStatusEvents = refuse

  // ----- creation ----------------------------------------------------------------

  /**
   * Creates one draft supplier order per routed supplier group. Idempotent
   * per (order, supplier): a group whose supplier already has a live
   * supplier order for this order returns it. A line may be in at most one
   * live supplier order, so a re-route to another supplier is refused
   * (`line_already_routed`) instead of buying twice. After a rejection or
   * cancellation a new generation may be created.
   */
  @InjectManager()
  async createFromRouting(
    input: {
      order_id: string
      store_id: string
      destination_country: string
      currency: string
      routing: RoutingResult
      /** The customer order lines the routing input used (line id → exact variant). */
      order_lines: { order_line_id: string; variant_id: string }[]
      connectors: Record<string, { id: string; kind: ConnectorKind }>
      actor: Actor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{ supplier_orders: SupplierOrderRow[]; created: string[] }>
  > {
    return this.createFromRouting_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async createFromRouting_(
    input: Parameters<SupplierOrderModuleService["createFromRouting"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{ supplier_orders: SupplierOrderRow[]; created: string[] }>
  > {
    const order_id = id(input?.order_id, "order_id")
    const store_id = id(input.store_id, "store_id")
    const actor = actorOf(input.actor)
    if (!/^[A-Z]{2}$/.test(input.destination_country ?? ""))
      throw new Err("invalid_request", 400, "destination_country is invalid")
    if (!/^[a-z]{3}$/.test(input.currency ?? ""))
      throw new Err("invalid_request", 400, "currency is invalid")
    if (input.routing?.status !== "routed")
      throw new Err("routing_blocked", 409, "the routing result is blocked")
    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `supplier_order:create:${order_id}`,
    ])

    const existing = (
      await sql.execute(
        `select * from "supplier_order" where "order_id" = ? and "deleted_at" is null order by "supplier_id", "generation"`,
        [order_id]
      )
    ).map(toOrder)
    if (existing.some((o) => o.store_id !== store_id)) throw notFound()
    const live = existing.filter(
      (o) => !(LIVE_STATUSES_EXCLUDED as readonly string[]).includes(o.status)
    )
    const liveItems = live.length
      ? (
          await sql.execute(
            `select * from "supplier_order_item" where "supplier_order_id" in (${marks(live)}) and "deleted_at" is null`,
            live.map((o) => o.id)
          )
        ).map(toItem)
      : []
    const variantOf = new Map(
      (input.order_lines ?? []).map((l) => [
        id(l.order_line_id, "order_line_id"),
        id(l.variant_id, "variant_id"),
      ])
    )
    const lineOwner = new Map(
      liveItems.map((i) => [
        i.order_line_id,
        live.find((o) => o.id === i.supplier_order_id)!,
      ])
    )

    const result: SupplierOrderRow[] = []
    const created: string[] = []
    const events: AcEvent[] = []
    for (const group of input.routing.groups) {
      const supplier_id = id(group.supplier_id, "supplier_id")
      const owners = new Set(
        group.lines.map((l) => lineOwner.get(l.order_line_id)?.id)
      )
      const reuse = live.find((o) => o.supplier_id === supplier_id)
      if (reuse) {
        if ([...owners].some((o) => o !== undefined && o !== reuse.id))
          throw new Err(
            "line_already_routed",
            409,
            "an order line is already in another live supplier order"
          )
        // A repeat call must describe the same supplier order; a changed
        // routing never silently drops or adds lines (cancel first).
        const have = liveItems
          .filter((i) => i.supplier_order_id === reuse.id)
          .map((i) => `${i.order_line_id}:${i.quantity}`)
          .sort()
        const want = group.lines
          .map((l) => `${l.order_line_id}:${l.quantity}`)
          .sort()
        if (have.length !== want.length || have.some((v, k) => v !== want[k]))
          throw new Err(
            "routing_changed",
            409,
            "the live supplier order for this supplier has different lines"
          )
        result.push(reuse)
        continue
      }
      if ([...owners].some((o) => o !== undefined))
        throw new Err(
          "line_already_routed",
          409,
          "an order line is already in another live supplier order"
        )
      const connector = input.connectors[supplier_id]
      if (!connector || !["live", "simulation"].includes(connector.kind))
        throw new Err(
          "connector_unavailable",
          409,
          "no connector serves this supplier"
        )
      id(connector.id, "connector_id")
      if (group.lines.length === 0)
        throw new Err("invalid_request", 400, "empty supplier group")
      let total = 0
      for (const l of group.lines) {
        id(l.order_line_id, "order_line_id")
        if (!REF.test(l.supplier_variant_ref ?? ""))
          throw new Err(
            "invalid_request",
            400,
            "supplier_variant_ref is invalid"
          )
        if (
          !Number.isSafeInteger(l.quantity) ||
          l.quantity < 1 ||
          l.quantity > 1000
        )
          throw new Err("invalid_request", 400, "quantity is invalid")
        if (!variantOf.has(l.order_line_id))
          throw new Err(
            "invalid_request",
            400,
            "a routed line is not an order line"
          )
        if (l.currency !== input.currency)
          throw new Err(
            "invalid_request",
            400,
            "line currency differs from the order currency"
          )
        total += minor(l.expected_cost_minor, "expected_cost_minor")
      }
      minor(total, "expected_cost_minor")
      const generation =
        existing
          .filter((o) => o.supplier_id === supplier_id)
          .reduce((m, o) => Math.max(m, o.generation), 0) + 1
      const soId = generateEntityId(undefined, "suord")
      const rows = await sql.execute(
        `insert into "supplier_order" ("id", "order_id", "store_id", "supplier_id", "generation", "connector_id", "connector_kind", "status", "idempotency_key", "currency", "destination_country", "expected_cost_minor")
         values (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?) returning *`,
        [
          soId,
          order_id,
          store_id,
          supplier_id,
          generation,
          connector.id,
          connector.kind,
          `so:${soId}:v1`,
          input.currency,
          input.destination_country,
          total,
        ]
      )
      for (const l of group.lines) {
        await sql.execute(
          `insert into "supplier_order_item" ("id", "supplier_order_id", "order_line_id", "variant_id", "supplier_variant_ref", "quantity", "expected_cost_minor")
           values (?, ?, ?, ?, ?, ?, ?)`,
          [
            generateEntityId(undefined, "suoit"),
            soId,
            l.order_line_id,
            variantOf.get(l.order_line_id),
            l.supplier_variant_ref,
            l.quantity,
            l.expected_cost_minor,
          ]
        )
      }
      await insertTransition(
        sql,
        soId,
        null,
        "draft",
        actor,
        "created_from_routing",
        null
      )
      const row = toOrder(rows[0])
      for (const l of group.lines) lineOwner.set(l.order_line_id, row)
      result.push(row)
      created.push(row.id)
      events.push(
        event("ac.supplier_order.created", row, row.idempotency_key, {
          supplier_id,
          connector_kind: row.connector_kind,
          expected_cost_minor: row.expected_cost_minor,
          currency: row.currency,
          line_count: group.lines.length,
        })
      )
    }
    return { supplier_orders: result, created, events, exceptions: [] }
  }

  // ----- reads ---------------------------------------------------------------------

  @InjectManager()
  async getSupplierOrder(
    supplier_order_id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<SupplierOrderRow & { items: SupplierOrderItemRow[] }> {
    const sql = sharedContext.manager as unknown as Sql
    const order = await loadOrder(
      sql,
      id(supplier_order_id, "id"),
      id(store_id, "store_id"),
      false
    )
    const items = await loadItems(sql, order.id)
    return { ...order, items }
  }

  /**
   * B165-06: every item of the customer order's supplier orders with its
   * supplier order's status (post-purchase reads supplier-cancelled lines
   * for the shipping refund). Store scoped; empty when there are none.
   */
  @InjectManager()
  async listOrderLineStatuses(
    order_id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ order_line_id: string; quantity: number; status: string }[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select i."order_line_id", i."quantity", o."status" from "supplier_order_item" i join "supplier_order" o on o."id" = i."supplier_order_id" where o."order_id" = ? and o."store_id" = ? and o."deleted_at" is null and i."deleted_at" is null`,
      [id(order_id, "order_id"), id(store_id, "store_id")]
    )
    return rows.map((r: any) => ({
      order_line_id: String(r.order_line_id),
      quantity: Number(r.quantity),
      status: String(r.status),
    }))
  }

  @InjectManager()
  async listScoped(
    filter: {
      store_id: string
      order_id?: string
      status?: SupplierOrderStatus
      supplier_id?: string
    },
    page: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ supplier_orders: SupplierOrderRow[]; count: number }> {
    const where = [`"deleted_at" is null`, `"store_id" = ?`]
    const params: unknown[] = [id(filter?.store_id, "store_id")]
    if (filter.order_id !== undefined) {
      where.push(`"order_id" = ?`)
      params.push(id(filter.order_id, "order_id"))
    }
    if (filter.supplier_id !== undefined) {
      where.push(`"supplier_id" = ?`)
      params.push(id(filter.supplier_id, "supplier_id"))
    }
    if (filter.status !== undefined) {
      if (!SUPPLIER_ORDER.states.includes(filter.status))
        throw new Err("invalid_request", 400, "status is invalid")
      where.push(`"status" = ?`)
      params.push(filter.status)
    }
    const limit = Math.min(Math.max(Math.trunc(page.limit ?? 50), 1), 100)
    const offset = Math.max(Math.trunc(page.offset ?? 0), 0)
    const sql = sharedContext.manager as unknown as Sql
    const cond = where.join(" and ")
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "supplier_order" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select * from "supplier_order" where ${cond} order by "created_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    return { supplier_orders: rows.map(toOrder), count: Number(count) }
  }

  /**
   * Traceability (contract 4.4): customer order → supplier orders → items →
   * transitions, governance answers and submissions → shipments with their
   * items and status events, by IDs, in one read. 404 when the order has no
   * supplier order in this store.
   */
  @InjectManager()
  async getTrace(
    order_id: string,
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ) {
    const sql = sharedContext.manager as unknown as Sql
    const orders = (
      await sql.execute(
        `select * from "supplier_order" where "order_id" = ? and "store_id" = ? and "deleted_at" is null order by "created_at", "id"`,
        [id(order_id, "order_id"), id(store_id, "store_id")]
      )
    ).map(toOrder)
    if (orders.length === 0) throw notFound()
    const ids = orders.map((o) => o.id)
    const by = <T extends { supplier_order_id: string }>(
      rows: T[],
      soId: string
    ) => rows.filter((r) => r.supplier_order_id === soId)
    const items = (
      await sql.execute(
        `select * from "supplier_order_item" where "supplier_order_id" in (${marks(ids)}) and "deleted_at" is null order by "order_line_id"`,
        ids
      )
    ).map(toItem)
    const transitions = await sql.execute(
      `select * from "supplier_order_transition" where "supplier_order_id" in (${marks(ids)}) and "deleted_at" is null order by "at", "id"`,
      ids
    )
    const submissions = (
      await sql.execute(
        `select * from "supplier_order_submission" where "supplier_order_id" in (${marks(ids)}) and "deleted_at" is null order by "attempt"`,
        ids
      )
    ).map(toSubmission)
    const authorizations = await sql.execute(
      `select * from "supplier_order_authorization" where "supplier_order_id" in (${marks(ids)}) and "deleted_at" is null order by "at", "id"`,
      ids
    )
    const shipments = (
      await sql.execute(
        `select * from "shipment" where "supplier_order_id" in (${marks(ids)}) and "store_id" = ? and "deleted_at" is null order by "created_at", "id"`,
        [...ids, store_id]
      )
    ).map(toShipment)
    const shipmentIds = shipments.map((s) => s.id)
    const shipmentItems = shipmentIds.length
      ? await sql.execute(
          `select * from "shipment_item" where "shipment_id" in (${marks(shipmentIds)}) and "deleted_at" is null`,
          shipmentIds
        )
      : []
    const statusEvents = shipmentIds.length
      ? await sql.execute(
          `select * from "shipment_status_event" where "shipment_id" in (${marks(shipmentIds)}) and "deleted_at" is null order by "observed_at", "id"`,
          shipmentIds
        )
      : []
    return {
      order_id,
      store_id,
      supplier_orders: orders.map((o) => ({
        ...o,
        items: by(items, o.id),
        transitions: by(transitions, o.id).map((t: any) => ({
          id: t.id,
          from: t.from_status ?? null,
          to: t.to_status,
          actor_type: t.actor_type,
          actor_id: t.actor_id,
          reason_code: t.reason_code,
          evidence_ref: t.evidence_ref ?? null,
          at: new Date(t.at),
        })),
        authorizations: by(authorizations, o.id).map((a: any) => ({
          id: a.id,
          submission_id: a.submission_id,
          governance_key: a.governance_key,
          decision: a.decision,
          policy_version: a.policy_version,
          reasons: json(a.reasons),
          approval_request_id: a.approval_request_id ?? null,
          at: new Date(a.at),
        })),
        submissions: by(submissions, o.id),
        shipments: by(shipments, o.id).map((s) => ({
          ...s,
          items: shipmentItems
            .filter((i: any) => i.shipment_id === s.id)
            .map((i: any) => ({
              id: i.id,
              supplier_order_item_id: i.supplier_order_item_id,
              quantity: Number(i.quantity),
            })),
          status_events: statusEvents
            .filter((e: any) => e.shipment_id === s.id)
            .map((e: any) => ({
              id: e.id,
              status: e.status,
              source: e.source,
              observed_at: new Date(e.observed_at),
              raw_code: e.raw_code ?? null,
              applied: e.applied,
            })),
        })),
      })),
    }
  }

  // ----- submission ------------------------------------------------------------------

  /**
   * Claims the next submission attempt. Moves `draft` or `awaiting_approval`
   * to `submission_pending` first. Refuses (409) when another attempt is
   * live (`claim_conflict`), when a previous attempt expired (it becomes
   * uncertain: `submission_uncertain`), during backoff (`retry_backoff`),
   * when the attempts are used up (`retries_exhausted`, order to
   * manual_intervention), when the lines changed (`request_changed`), and
   * in any other status (`invalid_state`, `blocked_by_policy`). Changes made
   * before a refusal (the sweep, the exhaustion) are committed.
   */
  @InjectManager()
  async claimSubmission(
    input: {
      supplier_order_id: string
      store_id: string
      worker_id: string
      actor: Actor
      lease_ms?: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{
      submission: SubmissionRow
      request: SupplierOrderRequest
      order: SupplierOrderRow
    }>
  > {
    const r = await this.claimSubmission_(input, sharedContext)
    if ("error" in r) {
      throw Object.assign(r.error, {
        events: r.events,
        exceptions: r.exceptions,
      })
    }
    return r
  }

  @InjectTransactionManager()
  protected async claimSubmission_(
    input: Parameters<SupplierOrderModuleService["claimSubmission"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    | WithEvents<{
        submission: SubmissionRow
        request: SupplierOrderRequest
        order: SupplierOrderRow
      }>
    | { error: Err; events: AcEvent[]; exceptions: ExceptionRequest[] }
  > {
    const soId = id(input?.supplier_order_id, "supplier_order_id")
    const store_id = id(input.store_id, "store_id")
    const worker = id(input.worker_id, "worker_id")
    const actor = actorOf(input.actor)
    const lease_ms = Math.min(
      Math.max(Math.trunc(input.lease_ms ?? DEFAULT_CLAIM_LEASE_MS), 1_000),
      3_600_000
    )
    const sql = sharedContext.transactionManager as unknown as Sql
    let order = await loadOrder(sql, soId, store_id, true)
    const events: AcEvent[] = []
    const exceptions: ExceptionRequest[] = []

    const swept = await sweepOrder(sql, order)
    if (swept) {
      events.push(...swept.events)
      exceptions.push(...swept.exceptions)
      return {
        error: new Err(
          "submission_uncertain",
          409,
          "a previous attempt expired; reconcile first"
        ),
        events,
        exceptions,
      }
    }
    const live = await sql.execute(
      `select 1 from "supplier_order_submission" where "supplier_order_id" = ? and "state" in ('claimed', 'sent') and "deleted_at" is null`,
      [soId]
    )
    if (live[0])
      return {
        error: new Err("claim_conflict", 409, "another attempt is in progress"),
        events,
        exceptions,
      }
    if (order.status === "blocked_by_policy")
      return {
        error: new Err(
          "blocked_by_policy",
          409,
          "governance blocked this supplier order; an admin must reset it"
        ),
        events,
        exceptions,
      }
    if (
      !["draft", "awaiting_approval", "submission_pending"].includes(
        order.status
      )
    )
      return {
        error: new Err(
          "invalid_state",
          409,
          `cannot submit a supplier order in status ${order.status}`
        ),
        events,
        exceptions,
      }
    const [due] = await sql.execute(
      `select (? ::timestamptz > clock_timestamp()) as wait`,
      [order.next_attempt_at]
    )
    if (order.next_attempt_at && due?.wait)
      return {
        error: new Err("retry_backoff", 409, "the next attempt is not due yet"),
        events,
        exceptions,
      }
    const [{ sent }] = await sql.execute(
      `select count(*)::int as sent from "supplier_order_submission" where "supplier_order_id" = ? and "sent_at" is not null and "deleted_at" is null`,
      [soId]
    )
    if (Number(sent) >= MAX_SEND_ATTEMPTS) {
      if (order.status === "submission_pending") {
        await transition(
          sql,
          order,
          "manual_intervention",
          SYSTEM,
          "retries_exhausted",
          null
        )
        exceptions.push(
          exceptionFor(
            order,
            "supplier_submission_uncertain",
            "retries_exhausted"
          )
        )
      }
      return {
        error: new Err(
          "retries_exhausted",
          409,
          "the submission attempts are used up"
        ),
        events,
        exceptions,
      }
    }
    const items = await loadItems(sql, soId)
    const request = buildRequest(order, items)
    const hash = requestHash(request)
    const changed = await sql.execute(
      `select 1 from "supplier_order_submission" where "supplier_order_id" = ? and "request_hash" <> ? and "deleted_at" is null limit 1`,
      [soId, hash]
    )
    if (changed[0])
      return {
        error: new Err(
          "request_changed",
          409,
          "the request differs from an earlier attempt"
        ),
        events,
        exceptions,
      }
    if (order.status !== "submission_pending") {
      order = await transition(
        sql,
        order,
        "submission_pending",
        actor,
        "submission_requested",
        null
      )
    }
    const [{ next }] = await sql.execute(
      `select coalesce(max("attempt"), 0) + 1 as next from "supplier_order_submission" where "supplier_order_id" = ?`,
      [soId]
    )
    const attempt = Number(next)
    let rows: any[]
    try {
      rows = await sql.execute(
        `insert into "supplier_order_submission" ("id", "supplier_order_id", "attempt", "state", "claimed_by", "claimed_at", "lease_until", "request_hash", "governance_key")
         select ?, ?, ?, 'claimed', ?, clock_timestamp(), clock_timestamp() + (? * interval '1 millisecond'), ?, ?
         where exists (select 1 from "supplier_order" where "id" = ? and "status" = 'submission_pending' and "deleted_at" is null)
           and not exists (select 1 from "supplier_order_submission" where "supplier_order_id" = ? and "state" in ('claimed', 'sent') and "deleted_at" is null)
         returning *`,
        [
          generateEntityId(undefined, "susub"),
          soId,
          attempt,
          worker,
          lease_ms,
          hash,
          `so:${soId}:attempt:${attempt}`,
          soId,
          soId,
        ]
      )
    } catch (e) {
      if ((e as { code?: string })?.code === "23505")
        return {
          error: new Err(
            "claim_conflict",
            409,
            "another attempt is in progress"
          ),
          events,
          exceptions,
        }
      throw e
    }
    if (!rows[0])
      return {
        error: new Err("claim_conflict", 409, "another attempt is in progress"),
        events,
        exceptions,
      }
    return {
      submission: toSubmission(rows[0]),
      request,
      order,
      events,
      exceptions,
    }
  }

  /**
   * Closes a claimed attempt that governance did not allow (contract 4.4):
   * the submission becomes `not_sent` (`governance_denied` or
   * `approval_required`), the answer is stored, and the order moves to
   * `blocked_by_policy` (plus a governance_denied exception) or
   * `awaiting_approval`.
   */
  @InjectManager()
  async recordGovernanceRefusal(
    input: {
      submission_id: string
      store_id: string
      authorization: Authorization
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<WithEvents<{ order: SupplierOrderRow }>> {
    return this.recordGovernanceRefusal_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordGovernanceRefusal_(
    input: Parameters<SupplierOrderModuleService["recordGovernanceRefusal"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<WithEvents<{ order: SupplierOrderRow }>> {
    const auth = input?.authorization
    if (!auth || auth.decision === "allow")
      throw new Err(
        "invalid_request",
        400,
        "only a deny or require_approval answer is recorded here"
      )
    const sql = sharedContext.transactionManager as unknown as Sql
    const { order, submission } = await loadSubmission(
      sql,
      input.submission_id,
      input.store_id
    )
    if (submission.state !== "claimed")
      throw new Err("invalid_state", 409, "the attempt is not claimed")
    const code =
      auth.decision === "deny" ? "governance_denied" : "approval_required"
    await sql.execute(
      `update "supplier_order_submission" set "state" = 'not_sent', "outcome_code" = ?, "finished_at" = clock_timestamp(), "updated_at" = now() where "id" = ?`,
      [code, submission.id]
    )
    await insertAuthorization(sql, order.id, submission, auth)
    const next = await transition(
      sql,
      order,
      auth.decision === "deny" ? "blocked_by_policy" : "awaiting_approval",
      SYSTEM,
      code,
      String(auth.policy_version ?? "unknown").slice(0, 128)
    )
    return {
      order: next,
      events: [],
      exceptions:
        auth.decision === "deny"
          ? [exceptionFor(order, "governance_denied", "governance_denied")]
          : [],
    }
  }

  /**
   * Writes `sent` (committed) immediately before the connector call. Accepts
   * only an `allow` Authorization (403 `governance_denied` otherwise) and
   * only a claim that is still live (409 `claim_lost`).
   */
  @InjectManager()
  async markSent(
    input: {
      submission_id: string
      store_id: string
      authorization: Authorization
      send_lease_ms: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<WithEvents<{ submission: SubmissionRow }>> {
    return this.markSent_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async markSent_(
    input: Parameters<SupplierOrderModuleService["markSent"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<WithEvents<{ submission: SubmissionRow }>> {
    if (input?.authorization?.decision !== "allow")
      throw new Err(
        "governance_denied",
        403,
        "sending needs an allow decision from governance"
      )
    const lease = Math.min(
      Math.max(Math.trunc(input.send_lease_ms), 1_000),
      3_600_000
    )
    const sql = sharedContext.transactionManager as unknown as Sql
    const { order, submission } = await loadSubmission(
      sql,
      input.submission_id,
      input.store_id
    )
    if (order.status !== "submission_pending")
      throw new Err(
        "claim_lost",
        409,
        "the supplier order is no longer pending"
      )
    const rows = await sql.execute(
      `update "supplier_order_submission" set "state" = 'sent', "sent_at" = clock_timestamp(), "lease_until" = clock_timestamp() + (? * interval '1 millisecond'), "updated_at" = now()
       where "id" = ? and "state" = 'claimed' and "lease_until" > clock_timestamp() returning *`,
      [lease, submission.id]
    )
    if (!rows[0])
      throw new Err("claim_lost", 409, "the claim expired or was taken over")
    await insertAuthorization(sql, order.id, submission, input.authorization)
    const sent = toSubmission(rows[0])
    return {
      submission: sent,
      events: [
        event("ac.supplier_order.submitted", order, order.idempotency_key, {
          attempt: sent.attempt,
          connector_kind: order.connector_kind,
          expected_cost_minor: order.expected_cost_minor,
          currency: order.currency,
        }),
      ],
      exceptions: [],
    }
  }

  /**
   * Maps the connector outcome of a `sent` attempt to states (contract 4.4).
   * An attempt that is no longer `sent` (the sweep made it uncertain while
   * the call was slow) only accepts a late ack for an order that is still
   * `submission_uncertain`; anything else is ignored (`applied: false`).
   */
  @InjectManager()
  async recordSubmissionOutcome(
    input: {
      submission_id: string
      store_id: string
      outcome: SubmissionOutcome
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<WithEvents<{ order: SupplierOrderRow; applied: boolean }>> {
    return this.recordSubmissionOutcome_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordSubmissionOutcome_(
    input: Parameters<SupplierOrderModuleService["recordSubmissionOutcome"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<WithEvents<{ order: SupplierOrderRow; applied: boolean }>> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const { order, submission } = await loadSubmission(
      sql,
      input?.submission_id,
      input?.store_id
    )
    let outcome = input.outcome
    if (
      !outcome ||
      !["accepted", "rejected", "not_sent", "uncertain"].includes(outcome.kind)
    )
      throw new Err("invalid_request", 400, "outcome is invalid")
    if (
      outcome.kind === "accepted" &&
      outcome.ack.currency !== order.currency
    ) {
      outcome = { kind: "uncertain", code: "ack_currency_mismatch" }
    }
    const lateAck =
      submission.state === "uncertain" &&
      outcome.kind === "accepted" &&
      order.status === "submission_uncertain"
    if (submission.state !== "sent" && !lateAck) {
      // An ack that can no longer be applied (the order was reconciled or
      // resolved meanwhile) means the supplier may hold an order we do not
      // track: never drop it silently (B127-03). A repeat of the ack that
      // was already applied asks for nothing.
      const sameAck =
        outcome.kind === "accepted" &&
        order.status !== "submission_uncertain" &&
        order.external_order_ref === outcome.ack.external_order_ref
      return {
        order,
        applied: false,
        events: [],
        exceptions:
          outcome.kind === "accepted" && !sameAck
            ? [
                exceptionFor(
                  order,
                  "supplier_submission_uncertain",
                  "late_ack_not_applied"
                ),
              ]
            : [],
      }
    }
    const code =
      outcome.kind === "accepted" ? "accepted" : outcome.code.slice(0, 64)
    const state = {
      accepted: "accepted",
      rejected: "rejected",
      not_sent: "not_sent",
      uncertain: "uncertain",
    }[outcome.kind]
    await sql.execute(
      `update "supplier_order_submission" set "state" = ?, "outcome_code" = ?, "finished_at" = coalesce("finished_at", clock_timestamp()), "updated_at" = now() where "id" = ?`,
      [state, lateAck ? "late_supplier_ack" : code, submission.id]
    )
    const events: AcEvent[] = []
    const exceptions: ExceptionRequest[] = []
    let next = order
    switch (outcome.kind) {
      case "accepted": {
        const ack = outcome.ack
        if (!REF.test(ack.external_order_ref))
          throw new Err("invalid_request", 400, "external_order_ref is invalid")
        minor(ack.confirmed_cost_minor, "confirmed_cost_minor")
        await sql.execute(
          `update "supplier_order" set "external_order_ref" = ?, "confirmed_cost_minor" = ?, "next_attempt_at" = null, "updated_at" = now() where "id" = ?`,
          [ack.external_order_ref, ack.confirmed_cost_minor, order.id]
        )
        next = await transition(
          sql,
          { ...order },
          "accepted",
          SYSTEM,
          lateAck ? "late_supplier_ack" : "supplier_ack",
          ack.external_order_ref
        )
        events.push(
          event("ac.supplier_order.accepted", next, order.idempotency_key, {
            external_order_ref: ack.external_order_ref,
            confirmed_cost_minor: ack.confirmed_cost_minor,
            currency: ack.currency,
            connector_kind: order.connector_kind,
          })
        )
        // IR-W2-92 M2: the ack is recorded (the supplier did buy), but a cost
        // above the governance-authorised amount opens an exception; the
        // order-ops runner stops the order in manual_intervention.
        if (
          costOverAuthorized({
            expected_cost_minor: order.expected_cost_minor,
            confirmed_cost_minor: ack.confirmed_cost_minor,
          })
        )
          exceptions.push(
            exceptionFor(order, "price_changed", COST_OVER_AUTHORIZED)
          )
        break
      }
      case "rejected":
        next = await transition(sql, order, "rejected", SYSTEM, code, null)
        events.push(
          event("ac.supplier_order.rejected", next, order.idempotency_key, {
            reason_code: code,
          })
        )
        exceptions.push(exceptionFor(order, "supplier_rejected", code))
        break
      case "not_sent": {
        const [{ sent }] = await sql.execute(
          `select count(*)::int as sent from "supplier_order_submission" where "supplier_order_id" = ? and "sent_at" is not null and "deleted_at" is null`,
          [order.id]
        )
        if (outcome.retryable && Number(sent) < MAX_SEND_ATTEMPTS) {
          await sql.execute(
            `update "supplier_order" set "next_attempt_at" = clock_timestamp() + (? * interval '1 second'), "updated_at" = now() where "id" = ?`,
            [
              RETRY_BACKOFF_BASE_S * 2 ** Math.max(Number(sent) - 1, 0),
              order.id,
            ]
          )
          next = await transition(
            sql,
            order,
            "submission_pending",
            SYSTEM,
            "not_sent_retry",
            code
          )
        } else {
          const reason = outcome.retryable
            ? "retries_exhausted"
            : "not_sent_not_retryable"
          next = await transition(
            sql,
            order,
            "manual_intervention",
            SYSTEM,
            reason,
            code
          )
          exceptions.push(
            exceptionFor(order, "supplier_submission_uncertain", reason)
          )
        }
        break
      }
      case "uncertain":
        next = await transition(
          sql,
          order,
          "submission_uncertain",
          SYSTEM,
          code,
          null
        )
        events.push(
          event("ac.supplier_order.uncertain", next, order.idempotency_key, {
            reason_code: code,
          })
        )
        // Reconciliation is an admin step: the owner must see the order (B127-03).
        exceptions.push(awaitingReconciliation(order))
        break
    }
    return { order: next, applied: true, events, exceptions }
  }

  /**
   * Crash rule for one supplier order under its own lock (contract 4.4), as
   * claimSubmission does: used before a reconciliation of that order.
   */
  @InjectManager()
  async sweepSupplierOrder(
    input: { supplier_order_id: string; store_id: string },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<WithEvents<{ swept: boolean }>> {
    return this.sweepSupplierOrder_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async sweepSupplierOrder_(
    input: { supplier_order_id: string; store_id: string },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<WithEvents<{ swept: boolean }>> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const order = await loadOrder(
      sql,
      id(input?.supplier_order_id, "supplier_order_id"),
      id(input.store_id, "store_id"),
      true
    )
    const r = await sweepOrder(sql, order)
    return {
      swept: r !== null,
      events: r?.events ?? [],
      exceptions: r?.exceptions ?? [],
    }
  }

  /**
   * Crash rule (contract 4.4): every `claimed` or `sent` attempt whose lease
   * has expired becomes `uncertain` and its order `submission_uncertain`.
   * Never reclaimed. Bounded per call.
   */
  @InjectManager()
  async sweepExpiredSubmissions(
    input: { limit?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<WithEvents<{ swept: string[] }>> {
    return this.sweepExpiredSubmissions_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async sweepExpiredSubmissions_(
    input: { limit?: number },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<WithEvents<{ swept: string[] }>> {
    const limit = Math.min(Math.max(Math.trunc(input?.limit ?? 50), 1), 500)
    const sql = sharedContext.transactionManager as unknown as Sql
    const due = await sql.execute(
      `select distinct "supplier_order_id" from "supplier_order_submission"
       where "state" in ('claimed', 'sent') and "lease_until" <= clock_timestamp() and "deleted_at" is null order by "supplier_order_id" limit ?`,
      [limit]
    )
    const swept: string[] = []
    const events: AcEvent[] = []
    const exceptions: ExceptionRequest[] = []
    for (const { supplier_order_id } of due) {
      const [row] = await sql.execute(
        `select * from "supplier_order" where "id" = ? and "deleted_at" is null for update skip locked`,
        [supplier_order_id]
      )
      // A locked order is being worked on; its own claim or a later sweep handles it.
      if (!row) continue
      const r = await sweepOrder(sql, toOrder(row))
      if (r) {
        swept.push(supplier_order_id)
        events.push(...r.events)
        exceptions.push(...r.exceptions)
      }
    }
    return { swept, events, exceptions }
  }

  /**
   * Resolves a `submission_uncertain` order from a connector lookup
   * (contract 4.4): found → accepted (a supplier-side rejection → rejected);
   * definitely absent → rejected `not_received`; otherwise →
   * manual_intervention and a supplier_submission_uncertain exception.
   */
  @InjectManager()
  async recordReconciliation(
    input: {
      supplier_order_id: string
      store_id: string
      result: ReconciliationResult
      actor: Actor
      /** How long after the latest send "absent" is still not trusted (default 15 min). */
      settle_ms?: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{
      order: SupplierOrderRow
      governance: ReconciledGovernance | null
    }>
  > {
    return this.recordReconciliation_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordReconciliation_(
    input: Parameters<SupplierOrderModuleService["recordReconciliation"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{
      order: SupplierOrderRow
      governance: ReconciledGovernance | null
    }>
  > {
    const actor = actorOf(input?.actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const order = await loadOrder(
      sql,
      id(input.supplier_order_id, "supplier_order_id"),
      id(input.store_id, "store_id"),
      true
    )
    if (order.status !== "submission_uncertain")
      throw new Err(
        "invalid_state",
        409,
        "only an uncertain supplier order is reconciled"
      )
    const raw = input.result
    // A snapshot for another idempotency key is not this order: inconclusive.
    const r: ReconciliationResult | undefined =
      raw?.kind === "found" &&
      raw.snapshot.idempotency_key !== null &&
      raw.snapshot.idempotency_key !== order.idempotency_key
        ? { kind: "unknown", code: "idempotency_key_mismatch" }
        : raw
    const events: AcEvent[] = []
    const exceptions: ExceptionRequest[] = []
    let next: SupplierOrderRow
    if (
      r?.kind === "found" &&
      ["accepted", "processing", "shipped"].includes(r.snapshot.status) &&
      r.snapshot.currency === order.currency
    ) {
      if (!REF.test(r.snapshot.external_order_ref))
        throw new Err("invalid_request", 400, "external_order_ref is invalid")
      const cost =
        r.snapshot.confirmed_cost_minor === null
          ? null
          : minor(r.snapshot.confirmed_cost_minor, "confirmed_cost_minor")
      await sql.execute(
        `update "supplier_order" set "external_order_ref" = ?, "confirmed_cost_minor" = ?, "updated_at" = now() where "id" = ?`,
        [r.snapshot.external_order_ref, cost, order.id]
      )
      next = await transition(
        sql,
        order,
        "accepted",
        actor,
        "reconciled_found",
        r.snapshot.external_order_ref
      )
      events.push(
        event("ac.supplier_order.accepted", next, order.idempotency_key, {
          external_order_ref: r.snapshot.external_order_ref,
          confirmed_cost_minor: cost,
          currency: order.currency,
          connector_kind: order.connector_kind,
          reconciled: true,
        })
      )
      if (
        costOverAuthorized({
          expected_cost_minor: order.expected_cost_minor,
          confirmed_cost_minor: cost,
        })
      )
        exceptions.push(
          exceptionFor(order, "price_changed", COST_OVER_AUTHORIZED)
        )
    } else if (r?.kind === "found" && r.snapshot.status === "rejected") {
      next = await transition(
        sql,
        order,
        "rejected",
        actor,
        "reconciled_rejected",
        r.snapshot.external_order_ref
      )
      events.push(
        event("ac.supplier_order.rejected", next, order.idempotency_key, {
          reason_code: "reconciled_rejected",
        })
      )
      exceptions.push(
        exceptionFor(order, "supplier_rejected", "reconciled_rejected")
      )
    } else if (r?.kind === "absent") {
      // A slow supplier may still create the order after our timeout, so a
      // lookup that finds nothing is trusted only after the settle window.
      const settle = Math.min(
        Math.max(Math.trunc(input.settle_ms ?? DEFAULT_RECONCILE_SETTLE_MS), 0),
        7 * 24 * 3_600_000
      )
      const [early] = await sql.execute(
        `select 1 as early from "supplier_order_submission"
         where "supplier_order_id" = ? and "sent_at" is not null and "deleted_at" is null
           and "sent_at" + (? * interval '1 millisecond') > clock_timestamp()
         limit 1`,
        [order.id, settle]
      )
      if (early)
        throw new Err(
          "reconcile_too_early",
          409,
          "the supplier may still create this order; reconcile again after the settle window"
        )
      next = await transition(
        sql,
        order,
        "rejected",
        actor,
        "not_received",
        null
      )
      events.push(
        event("ac.supplier_order.rejected", next, order.idempotency_key, {
          reason_code: "not_received",
        })
      )
    } else {
      const code =
        r?.kind === "unknown"
          ? r.code.slice(0, 64)
          : "reconciliation_inconclusive"
      next = await transition(
        sql,
        order,
        "manual_intervention",
        actor,
        "reconciliation_impossible",
        code
      )
      exceptions.push(
        exceptionFor(
          order,
          "supplier_submission_uncertain",
          "reconciliation_impossible"
        )
      )
    }
    // Resolve the latest uncertain attempt so the governance answer can be confirmed.
    let governance: ReconciledGovernance | null = null
    if (next.status === "accepted" || next.status === "rejected") {
      const [sub] = await sql.execute(
        `update "supplier_order_submission" set "state" = ?, "outcome_code" = ?, "updated_at" = now()
         where "id" = (select "id" from "supplier_order_submission" where "supplier_order_id" = ? and "state" = 'uncertain' and "deleted_at" is null order by "attempt" desc limit 1)
         returning "governance_key"`,
        [
          next.status,
          next.status === "accepted"
            ? "reconciled_found"
            : "reconciled_rejected",
          order.id,
        ]
      )
      if (sub)
        governance =
          next.status === "accepted"
            ? {
                idempotency_key: sub.governance_key,
                status: "succeeded",
                amount_minor: next.confirmed_cost_minor,
              }
            : { idempotency_key: sub.governance_key, status: "failed" }
    }
    return { order: next, governance, events, exceptions }
  }

  /** Admin resets a policy-blocked supplier order to draft (contract 4.1, admin only). */
  @InjectManager()
  async resetBlocked(
    input: { supplier_order_id: string; store_id: string; actor: Actor },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<SupplierOrderRow> {
    return this.resetBlocked_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async resetBlocked_(
    input: Parameters<SupplierOrderModuleService["resetBlocked"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<SupplierOrderRow> {
    const actor = actorOf(input?.actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const order = await loadOrder(
      sql,
      id(input.supplier_order_id, "supplier_order_id"),
      id(input.store_id, "store_id"),
      true
    )
    if (order.status !== "blocked_by_policy")
      throw new Err("invalid_state", 409, "the supplier order is not blocked")
    return transition(sql, order, "draft", actor, "admin_reset", null)
  }

  // ----- cancel (B111-01) -------------------------------------------------------------

  /**
   * Starts a cancel of one supplier order under its row lock (see
   * lib/supplier-orders/cancel.ts). Before purchase it is cancelled here
   * (`phase: "cancelled"`, `purchased: false`). A live purchase moves to
   * `cancellation_requested` (`phase: "requested"`): the caller asks the
   * connector and records the answer with recordCancelOutcome. Idempotent:
   * a repeat on a requested or cancelled order returns it unchanged
   * (`created: false`), so a retry resumes where the last call stopped.
   */
  @InjectManager()
  async requestCancellation(
    input: {
      supplier_order_id: string
      store_id: string
      actor: Actor
      reason_code: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{
      order: SupplierOrderRow
      phase: "requested" | "cancelled"
      purchased: boolean
      created: boolean
    }>
  > {
    return this.requestCancellation_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async requestCancellation_(
    input: Parameters<SupplierOrderModuleService["requestCancellation"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{
      order: SupplierOrderRow
      phase: "requested" | "cancelled"
      purchased: boolean
      created: boolean
    }>
  > {
    const actor = actorOf(input?.actor)
    const reason = code(input?.reason_code, "reason_code")
    const sql = sharedContext.transactionManager as unknown as Sql
    const order = await loadOrder(
      sql,
      id(input.supplier_order_id, "supplier_order_id"),
      id(input.store_id, "store_id"),
      true
    )
    const none = { events: [], exceptions: [] }
    if (order.status === "cancelled")
      return {
        order,
        phase: "cancelled",
        purchased: LIVE_CANCELLABLE.includes(
          (await priorStatus(sql, order.id)) ?? "draft"
        ),
        created: false,
        ...none,
      }
    if (order.status === "cancellation_requested")
      return {
        order,
        phase: "requested",
        purchased: true,
        created: false,
        ...none,
      }
    const plan = cancelPlan(
      order.status,
      await shipmentCount(sql, order.id),
      !!order.external_order_ref
    )
    if (plan.kind === "refuse")
      throw new Err(
        plan.code,
        409,
        plan.code === "supplier_order_in_flight"
          ? "the supplier order is being submitted or is uncertain; reconcile it first"
          : `a ${order.status} supplier order cannot be cancelled`
      )
    if (plan.kind === "local") {
      const live = await sql.execute(
        `select 1 from "supplier_order_submission" where "supplier_order_id" = ? and "state" in ('claimed', 'sent', 'uncertain', 'accepted') and "deleted_at" is null limit 1`,
        [order.id]
      )
      if (live[0])
        throw new Err(
          "supplier_order_in_flight",
          409,
          "the supplier order has a live submission; reconcile it first"
        )
      const requested = await transition(
        sql,
        order,
        "cancellation_requested",
        actor,
        reason,
        null
      )
      const next = await transition(
        sql,
        requested,
        "cancelled",
        actor,
        "cancelled_before_purchase",
        null
      )
      return {
        order: next,
        phase: "cancelled",
        purchased: false,
        created: true,
        events: [
          event("ac.supplier_order.cancelled", next, `${next.id}:cancelled`, {
            purchased: false,
          }),
        ],
        exceptions: [],
      }
    }
    const next = await transition(
      sql,
      order,
      "cancellation_requested",
      actor,
      reason,
      null
    )
    return {
      order: next,
      phase: "requested",
      purchased: true,
      created: true,
      ...none,
    }
  }

  /**
   * Records the connector's answer to a cancel (under the row lock):
   * `cancelled` -> supplier order cancelled and `ac.supplier_order.cancelled`;
   * `refused` -> back to the status before the request, with a
   * `cancellation_conflict` exception; `unknown` -> stays parked in
   * `cancellation_requested` (exception, retry later). A parcel recorded
   * meanwhile wins over a `cancelled` answer: the order goes back and is
   * escalated (goods may be on the way). Idempotent: a repeat on a
   * cancelled order returns it (`created: false`); any other status means
   * the request was already resolved and answers 409 `invalid_state`.
   */
  @InjectManager()
  async recordCancelOutcome(
    input: {
      supplier_order_id: string
      store_id: string
      actor: Actor
      outcome: CancelOutcome
      code?: string | null
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{
      order: SupplierOrderRow
      result: "cancelled" | "refused" | "parked" | "conflict"
      created: boolean
    }>
  > {
    return this.recordCancelOutcome_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordCancelOutcome_(
    input: Parameters<SupplierOrderModuleService["recordCancelOutcome"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{
      order: SupplierOrderRow
      result: "cancelled" | "refused" | "parked" | "conflict"
      created: boolean
    }>
  > {
    const actor = actorOf(input?.actor)
    if (!["cancelled", "refused", "unknown"].includes(input?.outcome))
      throw new Err("invalid_request", 400, "outcome is invalid")
    const evidence =
      input.code === undefined || input.code === null
        ? null
        : code(input.code, "code")
    const sql = sharedContext.transactionManager as unknown as Sql
    const order = await loadOrder(
      sql,
      id(input.supplier_order_id, "supplier_order_id"),
      id(input.store_id, "store_id"),
      true
    )
    if (order.status === "cancelled")
      return {
        order,
        result: "cancelled",
        created: false,
        events: [],
        exceptions: [],
      }
    if (order.status !== "cancellation_requested") {
      // IR-W2-99 L2: a parallel caller already resolved the request (e.g. as
      // refused) and this supplier answer says cancelled: the two answers
      // disagree, so escalate instead of losing the supplier-side cancel.
      if (
        input.outcome === "cancelled" &&
        LIVE_CANCELLABLE.includes(order.status) &&
        (await priorStatus(sql, order.id)) !== null
      )
        return {
          order,
          result: "conflict",
          created: false,
          events: [],
          exceptions: [
            exceptionFor(
              order,
              "cancellation_conflict",
              "supplier_cancel_answers_disagree"
            ),
          ],
        }
      throw new Err(
        "invalid_state",
        409,
        "the supplier order has no open cancel request"
      )
    }
    if (input.outcome === "unknown")
      return {
        order,
        result: "parked",
        created: false,
        events: [],
        exceptions: [
          exceptionFor(
            order,
            "cancellation_conflict",
            "supplier_cancel_unknown"
          ),
        ],
      }
    const shipments = await shipmentCount(sql, order.id)
    if (input.outcome === "cancelled" && shipments === 0) {
      const next = await transition(
        sql,
        order,
        "cancelled",
        actor,
        "supplier_cancelled",
        evidence
      )
      return {
        order: next,
        result: "cancelled",
        created: true,
        events: [
          event("ac.supplier_order.cancelled", next, `${next.id}:cancelled`, {
            purchased: true,
          }),
        ],
        exceptions: [],
      }
    }
    const prior = (await priorStatus(sql, order.id)) ?? "accepted"
    const back = await transition(
      sql,
      order,
      prior,
      actor,
      input.outcome === "refused"
        ? "supplier_cancel_refused"
        : "supplier_cancel_conflict",
      evidence,
      prior
    )
    const next = shipments > 0 ? await reapplyShipments(sql, back, actor) : back
    return {
      order: next,
      result: input.outcome === "refused" ? "refused" : "conflict",
      created: true,
      events: [],
      exceptions: [
        exceptionFor(
          next,
          "cancellation_conflict",
          input.outcome === "refused"
            ? "supplier_cancel_refused"
            : "supplier_cancelled_after_shipment"
        ),
      ],
    }
  }

  /** Records that an exception could not be opened (no port or it failed), so a sweep can retry it. */
  @InjectManager()
  async recordPendingException(
    input: {
      supplier_order_id: string
      store_id: string
      exception: ExceptionRequest
      reason: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const sql = sharedContext.manager as unknown as Sql
    await sql.execute(
      `update "supplier_order" set "pending_exception" = ?::jsonb, "updated_at" = now() where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [
        JSON.stringify({
          kind: input.exception.kind,
          reason_code: input.exception.reason_code,
          failure: input.reason.slice(0, 64),
        }),
        id(input.supplier_order_id, "supplier_order_id"),
        id(input.store_id, "store_id"),
      ]
    )
  }

  /**
   * Supplier orders whose exception could not be opened, oldest update
   * first, for the sweep job to retry (limit 1..500, default 100).
   */
  @InjectManager()
  async listPendingExceptions(
    input: { limit?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    {
      supplier_order_id: string
      store_id: string
      order_id: string
      exception: ExceptionRequest
    }[]
  > {
    const raw = Number(input?.limit ?? 100)
    const limit = Number.isFinite(raw)
      ? Math.min(Math.max(Math.trunc(raw), 1), 500)
      : 100
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select "id", "store_id", "order_id", "pending_exception" from "supplier_order"
       where "pending_exception" is not null and "deleted_at" is null
       order by "updated_at" asc, "id" asc limit ?`,
      [limit]
    )
    return rows.map((r: any) => {
      const p = json(r.pending_exception) as {
        kind: ExceptionKind
        reason_code: string
      }
      return {
        supplier_order_id: r.id,
        store_id: r.store_id,
        order_id: r.order_id,
        exception: {
          kind: p.kind,
          reason_code: p.reason_code,
          supplier_order_id: r.id,
          order_id: r.order_id,
          store_id: r.store_id,
        },
      }
    })
  }

  /**
   * Compare-and-clear: removes the pending exception only when the stored
   * kind and reason code still match (a newer failure is kept). Store scoped.
   */
  @InjectManager()
  async clearPendingException(
    input: {
      supplier_order_id: string
      store_id: string
      kind: ExceptionKind
      reason_code: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ cleared: boolean }> {
    if (
      typeof input?.kind !== "string" ||
      typeof input.reason_code !== "string"
    )
      throw new Err("invalid_request", 400, "kind and reason_code are required")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "supplier_order" set "pending_exception" = null, "updated_at" = now()
       where "id" = ? and "store_id" = ? and "deleted_at" is null
         and "pending_exception"->>'kind' = ? and "pending_exception"->>'reason_code' = ?
       returning "id"`,
      [
        id(input.supplier_order_id, "supplier_order_id"),
        id(input.store_id, "store_id"),
        input.kind,
        input.reason_code,
      ]
    )
    return { cleared: rows.length > 0 }
  }

  // ----- shipments -------------------------------------------------------------------

  /**
   * Records one parcel with its items (partial and multi-package shipments).
   * Idempotent on (supplier order, external_shipment_ref). Quantities per
   * item may never exceed what was ordered across all shipments. The
   * supplier order moves to partially_shipped or shipped when its status
   * allows it; otherwise the parcel is still stored as evidence.
   */
  @InjectManager()
  async recordShipment(
    input: RecordShipmentInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{
      shipment: ShipmentRow
      created: boolean
      order: SupplierOrderRow
    }>
  > {
    return this.recordShipment_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordShipment_(
    input: RecordShipmentInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{
      shipment: ShipmentRow
      created: boolean
      order: SupplierOrderRow
    }>
  > {
    const sql = sharedContext.transactionManager as unknown as Sql
    const order = await loadOrder(
      sql,
      id(input?.supplier_order_id, "supplier_order_id"),
      id(input.store_id, "store_id"),
      true
    )
    const source = checkSource(input.source)
    const observed = isoDate(input.observed_at, "observed_at")
    const status = input.status ?? "pending"
    if (!SHIPMENT.states.includes(status))
      throw new Err("invalid_request", 400, "status is invalid")
    if (
      [
        "draft",
        "awaiting_approval",
        "blocked_by_policy",
        "submission_pending",
        "submission_uncertain",
        "rejected",
      ].includes(order.status)
    )
      throw new Err(
        "invalid_state",
        409,
        `no shipment can exist for a supplier order in status ${order.status}`
      )
    const actor = shipmentActor(source, input.actor)
    const extRef = input.external_shipment_ref ?? null
    if (extRef !== null && !REF.test(extRef))
      throw new Err("invalid_request", 400, "external_shipment_ref is invalid")
    // Admin entries carry a client key: the same key with another payload is a conflict.
    const payloadHash = source === "admin" ? shipmentPayloadHash(input) : null
    if (extRef !== null) {
      const [dupe] = await sql.execute(
        `select * from "shipment" where "supplier_order_id" = ? and "external_shipment_ref" = ? and "deleted_at" is null`,
        [order.id, extRef]
      )
      if (
        dupe &&
        payloadHash !== null &&
        dupe.request_hash &&
        dupe.request_hash !== payloadHash
      )
        throw new Err(
          "idempotency_key_reused",
          409,
          "this idempotency key was used for a different parcel"
        )
      if (dupe)
        return {
          shipment: toShipment(dupe),
          created: false,
          order,
          events: [],
          // IR-W2-131 M1: the exception opens after commit, so a crash or a
          // failed port can lose it; a replay re-raises it (deduped while open).
          exceptions: shipmentCancelConflict(order.status)
            ? [
                exceptionFor(
                  order,
                  "cancellation_conflict",
                  "shipment_after_cancel"
                ),
              ]
            : [],
        }
    }
    const carrier = input.carrier_code ?? null
    if (carrier !== null && !CODE.test(carrier))
      throw new Err("invalid_request", 400, "carrier_code is invalid")
    const tracking = input.tracking_number ?? null
    if (tracking !== null && !TRACKING_NUMBER.test(tracking))
      throw new Err("invalid_request", 400, "tracking_number is invalid")
    let tracking_url: string | null = null
    let rejected: string | null = null
    if (input.tracking_url) {
      const check = checkTrackingUrl(carrier, input.tracking_url)
      if (check.ok) tracking_url = check.url
      else rejected = check.reason
    }
    const estimate = input.estimated_delivery
      ? isoDate(input.estimated_delivery, "estimated_delivery")
      : null
    const estimateSource = estimate
      ? (input.estimated_delivery_source ?? source)
      : null
    if (estimateSource !== null && !CODE.test(estimateSource))
      throw new Err(
        "invalid_request",
        400,
        "estimated_delivery_source is invalid"
      )
    const rawCode = input.raw_code ?? null
    if (rawCode !== null && !CODE.test(rawCode))
      throw new Err("invalid_request", 400, "raw_code is invalid")

    const items = await loadItems(sql, order.id)
    if (!Array.isArray(input.items) || input.items.length === 0)
      throw new Err(
        "invalid_request",
        400,
        "a shipment needs at least one item"
      )
    const shippedRows = await sql.execute(
      `select si."supplier_order_item_id", sum(si."quantity")::int as qty from "shipment_item" si
       join "shipment" s on s."id" = si."shipment_id" and s."deleted_at" is null
       where s."supplier_order_id" = ? and si."deleted_at" is null group by si."supplier_order_item_id"`,
      [order.id]
    )
    const shipped = new Map<string, number>(
      shippedRows.map((r: any) => [r.supplier_order_item_id, Number(r.qty)])
    )
    const seen = new Set<string>()
    for (const it of input.items) {
      const item = items.find((i) => i.id === it?.supplier_order_item_id)
      if (!item || seen.has(item.id))
        throw new Err(
          "invalid_request",
          400,
          "shipment item is unknown or repeated"
        )
      seen.add(item.id)
      if (!Number.isSafeInteger(it.quantity) || it.quantity < 1)
        throw new Err("invalid_request", 400, "shipment quantity is invalid")
      const after = (shipped.get(item.id) ?? 0) + it.quantity
      if (after > item.quantity)
        throw new Err(
          "quantity_exceeded",
          409,
          "more units shipped than ordered"
        )
      shipped.set(item.id, after)
    }
    const shId = generateEntityId(undefined, "shpm")
    const [row] = await sql.execute(
      `insert into "shipment" ("id", "supplier_order_id", "order_id", "store_id", "connector_kind", "external_shipment_ref", "carrier_code", "tracking_number", "tracking_url", "tracking_url_rejected", "status", "source", "estimated_delivery", "estimated_delivery_source", "delivered_at", "actor_type", "actor_id", "request_hash")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning *`,
      [
        shId,
        order.id,
        order.order_id,
        order.store_id,
        order.connector_kind,
        extRef,
        carrier,
        tracking,
        tracking_url,
        rejected,
        status,
        source,
        estimate,
        estimateSource,
        status === "delivered" ? observed : null,
        actor.type,
        actor.id,
        payloadHash,
      ]
    )
    for (const it of input.items) {
      await sql.execute(
        `insert into "shipment_item" ("id", "shipment_id", "supplier_order_item_id", "quantity") values (?, ?, ?, ?)`,
        [
          generateEntityId(undefined, "shpit"),
          shId,
          it.supplier_order_item_id,
          it.quantity,
        ]
      )
    }
    await sql.execute(
      `insert into "shipment_status_event" ("id", "shipment_id", "status", "source", "observed_at", "raw_code", "applied", "actor_type", "actor_id") values (?, ?, ?, ?, ?, ?, true, ?, ?)`,
      [
        generateEntityId(undefined, "shpev"),
        shId,
        status,
        source,
        observed,
        rawCode,
        actor.type,
        actor.id,
      ]
    )
    const full = items.every((i) => (shipped.get(i.id) ?? 0) >= i.quantity)
    let next = order
    const reason = full ? "shipment_complete" : "shipment_partial"
    if (full && canMove(next.status, "shipped")) {
      next = await transition(sql, next, "shipped", actor, reason, shId)
    } else if (!full) {
      if (next.status === "accepted")
        next = await transition(sql, next, "processing", actor, reason, shId)
      if (
        canMove(next.status, "partially_shipped") &&
        next.status !== "partially_shipped"
      )
        next = await transition(
          sql,
          next,
          "partially_shipped",
          actor,
          reason,
          shId
        )
    }
    const shipment = toShipment(row)
    const events = [
      event(
        "ac.shipment.updated",
        next,
        `${shId}:${status}:${observed.toISOString()}`,
        {
          shipment_id: shId,
          status,
          source,
          connector_kind: shipment.connector_kind,
          tracking_url_rejected: rejected,
          complete: full,
        },
        { shipment_id: shId }
      ),
    ]
    const exceptions: ExceptionRequest[] = []
    // A parcel for a supplier order that is being or was cancelled (B133-06):
    // the goods left anyway, and a cancelled supplier order no longer counts
    // for fulfilment, so the shipment would vanish from the order's progress
    // while the customer may be refunded. Never silent: an owner exception.
    // Covers the IR-W2-99 M1 case too (B136-03 DEC M1, IR-W2-174): any parcel on
    // a cancellation_requested/cancelled order opens this one exception and
    // holds refunds via refund-hold.ts (fail safe, also for a never-bought
    // local cancel; supersedes B156-01's bought-only rule).
    if (shipmentCancelConflict(order.status))
      exceptions.push(
        exceptionFor(next, "cancellation_conflict", "shipment_after_cancel")
      )
    if (status === "delivered") {
      const d = await afterDelivered(sql, next, actor)
      next = d.order
      events.push(
        event(
          "ac.shipment.delivered",
          next,
          `${shId}:delivered`,
          { shipment_id: shId },
          { shipment_id: shId }
        )
      )
    } else if (status === "lost" || status === "returned_to_sender") {
      const d = await afterLost(sql, next, status, shId, actor)
      next = d.order
      exceptions.push(...d.exceptions)
    }
    return { shipment, created: true, order: next, events, exceptions }
  }

  /**
   * Appends one status update of a shipment. A repeat of the same update is
   * stored once. A valid transition moves the shipment status; an invalid
   * one from the supplier or carrier is kept as evidence (`applied: false`),
   * from an admin it is refused (409). Delivered parcels may complete the
   * supplier order; lost or returned parcels send it to manual intervention.
   */
  @InjectManager()
  async recordShipmentStatus(
    input: RecordShipmentStatusInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{ shipment: ShipmentRow; applied: boolean; duplicate: boolean }>
  > {
    return this.recordShipmentStatus_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordShipmentStatus_(
    input: RecordShipmentStatusInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    WithEvents<{ shipment: ShipmentRow; applied: boolean; duplicate: boolean }>
  > {
    const store_id = id(input?.store_id, "store_id")
    const source = checkSource(input.source)
    const observed = isoDate(input.observed_at, "observed_at")
    if (!SHIPMENT.states.includes(input.status))
      throw new Err("invalid_request", 400, "status is invalid")
    const rawCode = input.raw_code ?? null
    if (rawCode !== null && !CODE.test(rawCode))
      throw new Err("invalid_request", 400, "raw_code is invalid")
    const actor = shipmentActor(source, input.actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const rows = input.shipment_id
      ? await sql.execute(
          `select * from "shipment" where "id" = ? and "store_id" = ? and "deleted_at" is null for update`,
          [id(input.shipment_id, "shipment_id"), store_id]
        )
      : await sql.execute(
          `select * from "shipment" where "supplier_order_id" = ? and "external_shipment_ref" = ? and "store_id" = ? and "deleted_at" is null for update`,
          [
            id(input.supplier_order_id, "supplier_order_id"),
            String(input.external_shipment_ref ?? ""),
            store_id,
          ]
        )
    if (!rows[0]) throw new Err("not_found", 404, "shipment not found")
    let shipment = toShipment(rows[0])
    const order = await loadOrder(
      sql,
      shipment.supplier_order_id,
      store_id,
      true
    )
    const [dupe] = await sql.execute(
      `select 1 from "shipment_status_event" where "shipment_id" = ? and "status" = ? and "source" = ? and "observed_at" = ? and "deleted_at" is null`,
      [shipment.id, input.status, source, observed]
    )
    if (dupe)
      return {
        shipment,
        applied: false,
        duplicate: true,
        events: [],
        exceptions: [],
      }
    const valid = SHIPMENT.canTransition(shipment.status, input.status)
    if (!valid && source === "admin")
      throw new Err(
        "invalid_transition",
        409,
        `shipment ${shipment.status} -> ${input.status} is not allowed`
      )
    await sql.execute(
      `insert into "shipment_status_event" ("id", "shipment_id", "status", "source", "observed_at", "raw_code", "applied", "actor_type", "actor_id") values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        generateEntityId(undefined, "shpev"),
        shipment.id,
        input.status,
        source,
        observed,
        rawCode,
        valid,
        actor.type,
        actor.id,
      ]
    )
    if (!valid)
      return {
        shipment,
        applied: false,
        duplicate: false,
        events: [],
        exceptions: [],
      }
    const estimate = input.estimated_delivery
      ? isoDate(input.estimated_delivery, "estimated_delivery")
      : null
    const [updated] = await sql.execute(
      `update "shipment" set "status" = ?, "delivered_at" = case when ? = 'delivered' then ?::timestamptz else "delivered_at" end,
         "estimated_delivery" = coalesce(?::timestamptz, "estimated_delivery"),
         "estimated_delivery_source" = case when ?::timestamptz is null then "estimated_delivery_source" else ? end,
         "updated_at" = now() where "id" = ? returning *`,
      [
        input.status,
        input.status,
        observed,
        estimate,
        estimate,
        source,
        shipment.id,
      ]
    )
    shipment = toShipment(updated)
    const events: AcEvent[] = [
      event(
        "ac.shipment.updated",
        order,
        `${shipment.id}:${input.status}:${observed.toISOString()}`,
        {
          shipment_id: shipment.id,
          status: input.status,
          source,
          connector_kind: shipment.connector_kind,
        },
        { shipment_id: shipment.id }
      ),
    ]
    const exceptions: ExceptionRequest[] = []
    if (input.status === "delivered") {
      await afterDelivered(sql, order, actor)
      events.push(
        event(
          "ac.shipment.delivered",
          order,
          `${shipment.id}:delivered`,
          { shipment_id: shipment.id },
          { shipment_id: shipment.id }
        )
      )
    } else if (
      input.status === "lost" ||
      input.status === "returned_to_sender"
    ) {
      const d = await afterLost(sql, order, input.status, shipment.id, actor)
      exceptions.push(...d.exceptions)
    }
    return { shipment, applied: true, duplicate: false, events, exceptions }
  }
}

// ----- helpers (all inside the caller's transaction) -----------------------------------

const SYSTEM: Actor = { type: "system", id: "supplier_order" }

/** What the caller confirms to governance after a reconciliation settled an attempt. */
export type ReconciledGovernance =
  | {
      idempotency_key: string
      status: "succeeded"
      amount_minor: number | null
    }
  | { idempotency_key: string; status: "failed" }
/**
 * Who recorded a shipment fact (audit): the admin user for source "admin"
 * (required, 403 otherwise), the system for supplier and carrier data.
 */
function shipmentActor(source: string, actor: Actor | undefined): Actor {
  if (source !== "admin") return SYSTEM
  if (!actor || actor.type !== "admin")
    throw new Err(
      "forbidden",
      403,
      "an admin shipment fact needs the admin user"
    )
  return actorOf(actor)
}

/** Hash of an admin parcel entry (without observed_at, which defaults to now). */
function shipmentPayloadHash(input: RecordShipmentInput): string {
  const est = input.estimated_delivery
  const items = [...(input.items ?? [])]
    .map((i) => [String(i?.supplier_order_item_id), Number(i?.quantity)])
    .sort((a, b) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : Number(a[1]) - Number(b[1])
    )
  return createHash("sha256")
    .update(
      JSON.stringify([
        "shipment-v1",
        input.carrier_code ?? null,
        input.tracking_number ?? null,
        input.tracking_url ?? null,
        input.status ?? "pending",
        est ? new Date(est as string).toISOString() : null,
        items,
      ])
    )
    .digest("hex")
}

/** "?, ?, ?" for an IN list (knex does not bind arrays to = any(?)). */
const marks = (list: readonly unknown[]) => list.map(() => "?").join(", ")

function checkSource(v: unknown): "supplier" | "carrier" | "admin" {
  if (v !== "supplier" && v !== "carrier" && v !== "admin")
    throw new Err("invalid_request", 400, "source is invalid")
  return v
}

async function loadOrder(
  sql: Sql,
  soId: string,
  store_id: string,
  lock: boolean
): Promise<SupplierOrderRow> {
  const rows = await sql.execute(
    `select * from "supplier_order" where "id" = ? and "store_id" = ? and "deleted_at" is null${lock ? " for update" : ""}`,
    [soId, store_id]
  )
  if (!rows[0]) throw notFound()
  return toOrder(rows[0])
}

async function loadItems(
  sql: Sql,
  soId: string
): Promise<SupplierOrderItemRow[]> {
  return (
    await sql.execute(
      `select * from "supplier_order_item" where "supplier_order_id" = ? and "deleted_at" is null order by "order_line_id", "id"`,
      [soId]
    )
  ).map(toItem)
}

/** Lock order: the supplier order row first, then the submission row. */
async function loadSubmission(
  sql: Sql,
  submission_id: unknown,
  store_id: unknown
) {
  const sub = await sql.execute(
    `select "supplier_order_id" from "supplier_order_submission" where "id" = ? and "deleted_at" is null`,
    [id(submission_id, "submission_id")]
  )
  if (!sub[0]) throw new Err("not_found", 404, "submission not found")
  const order = await loadOrder(
    sql,
    sub[0].supplier_order_id,
    id(store_id, "store_id"),
    true
  )
  const [row] = await sql.execute(
    `select * from "supplier_order_submission" where "id" = ? for update`,
    [submission_id]
  )
  return { order, submission: toSubmission(row) }
}

async function insertTransition(
  sql: Sql,
  soId: string,
  from: string | null,
  to: string,
  actor: Actor,
  reason: string,
  evidence: string | null
) {
  await sql.execute(
    `insert into "supplier_order_transition" ("id", "supplier_order_id", "from_status", "to_status", "actor_type", "actor_id", "reason_code", "evidence_ref", "at")
     values (?, ?, ?, ?, ?, ?, ?, ?, clock_timestamp())`,
    [
      generateEntityId(undefined, "sutr"),
      soId,
      from,
      to,
      actor.type,
      actor.id,
      reason,
      evidence,
    ]
  )
}

/** Checks the table (and admin-only exits), updates the status and appends the transition. */
async function transition(
  sql: Sql,
  order: SupplierOrderRow,
  to: SupplierOrderStatus,
  actor: Actor,
  reason: string,
  evidence: string | null,
  recorded?: SupplierOrderStatus | null
): Promise<SupplierOrderRow> {
  try {
    SUPPLIER_ORDER.assertTransition(order.status, to, { recorded })
  } catch {
    throw new Err(
      "invalid_transition",
      409,
      `supplier order ${order.status} -> ${to} is not allowed`
    )
  }
  if (SUPPLIER_ORDER.requiresAdmin(order.status, to) && actor.type !== "admin")
    throw new Err("forbidden", 403, "this transition needs an admin user")
  const [row] = await sql.execute(
    `update "supplier_order" set "status" = ?, "updated_at" = now() where "id" = ? and "status" = ? returning *`,
    [to, order.id, order.status]
  )
  if (!row)
    throw new Err("conflict", 409, "the supplier order changed concurrently")
  await insertTransition(
    sql,
    order.id,
    order.status,
    to,
    actor,
    reason,
    evidence
  )
  return toOrder(row)
}

async function insertAuthorization(
  sql: Sql,
  soId: string,
  submission: SubmissionRow,
  auth: Authorization
) {
  await sql.execute(
    `insert into "supplier_order_authorization" ("id", "supplier_order_id", "submission_id", "governance_key", "decision", "policy_version", "reasons", "approval_request_id", "at")
     values (?, ?, ?, ?, ?, ?, ?::jsonb, ?, clock_timestamp())`,
    [
      generateEntityId(undefined, "suauth"),
      soId,
      submission.id,
      submission.governance_key,
      auth.decision,
      String(auth.policy_version ?? "unknown").slice(0, 128),
      JSON.stringify(
        auth.decision === "allow"
          ? []
          : (auth.reasons ?? []).map((r) => String(r).slice(0, 64)).slice(0, 20)
      ),
      auth.decision === "require_approval"
        ? String(auth.approval_request_id).slice(0, 128)
        : null,
    ]
  )
}

/** The crash rule for one locked order. Returns null when nothing expired. */
async function sweepOrder(
  sql: Sql,
  order: SupplierOrderRow
): Promise<{ events: AcEvent[]; exceptions: ExceptionRequest[] } | null> {
  const expired = await sql.execute(
    `update "supplier_order_submission" set "state" = 'uncertain', "outcome_code" = 'lease_expired', "finished_at" = clock_timestamp(), "updated_at" = now()
     where "supplier_order_id" = ? and "state" in ('claimed', 'sent') and "lease_until" <= clock_timestamp() and "deleted_at" is null returning "id"`,
    [order.id]
  )
  if (!expired[0]) return null
  if (order.status !== "submission_pending")
    return { events: [], exceptions: [] }
  const next = await transition(
    sql,
    order,
    "submission_uncertain",
    SYSTEM,
    "lease_expired",
    expired[0].id
  )
  return {
    events: [
      event("ac.supplier_order.uncertain", next, order.idempotency_key, {
        reason_code: "lease_expired",
      }),
    ],
    exceptions: [awaitingReconciliation(order)],
  }
}

/**
 * Shipment facts move the order only along transitions the system may take,
 * also when an admin typed them in (the admin is recorded as the actor, but
 * recording a parcel is not an order-status decision).
 * A transition that needs an admin (for example out of manual_intervention)
 * is not taken: the shipment and its status event stay stored as evidence and
 * an admin decides the order status.
 */
async function shipmentCount(sql: Sql, soId: string): Promise<number> {
  const [r] = await sql.execute(
    `select count(*)::int as n from "shipment" where "supplier_order_id" = ? and "deleted_at" is null`,
    [soId]
  )
  return Number(r?.n ?? 0)
}

/** The status a supplier order had before its latest cancel request (null if none). */
async function priorStatus(
  sql: Sql,
  soId: string
): Promise<SupplierOrderStatus | null> {
  const [r] = await sql.execute(
    `select "from_status" from "supplier_order_transition" where "supplier_order_id" = ? and "to_status" = 'cancellation_requested' and "deleted_at" is null order by "at" desc, "id" desc limit 1`,
    [soId]
  )
  return (r?.from_status as SupplierOrderStatus | undefined) ?? null
}

/**
 * After a cancel request is undone, applies parcels recorded while it was
 * open (recordShipment stores them but cannot move a requested order).
 */
async function reapplyShipments(
  sql: Sql,
  order: SupplierOrderRow,
  actor: Actor
): Promise<SupplierOrderRow> {
  const items = await loadItems(sql, order.id)
  const rows = await sql.execute(
    `select si."supplier_order_item_id" as item, sum(si."quantity")::int as q
     from "shipment_item" si join "shipment" s on s."id" = si."shipment_id"
     where s."supplier_order_id" = ? and s."deleted_at" is null and si."deleted_at" is null
     group by si."supplier_order_item_id"`,
    [order.id]
  )
  const shipped = new Map<string, number>(
    rows.map((r: any) => [r.item, Number(r.q)])
  )
  if (shipped.size === 0) return order
  const full = items.every((i) => (shipped.get(i.id) ?? 0) >= i.quantity)
  let next = order
  if (full && canMove(next.status, "shipped"))
    return transition(sql, next, "shipped", actor, "shipment_reapplied", null)
  if (!full) {
    if (next.status === "accepted")
      next = await transition(
        sql,
        next,
        "processing",
        actor,
        "shipment_reapplied",
        null
      )
    if (canMove(next.status, "partially_shipped"))
      next = await transition(
        sql,
        next,
        "partially_shipped",
        actor,
        "shipment_reapplied",
        null
      )
  }
  return next
}

function canMove(
  from: SupplierOrderRow["status"],
  to: SupplierOrderRow["status"]
): boolean {
  return (
    SUPPLIER_ORDER.canTransition(from, to) &&
    !SUPPLIER_ORDER.requiresAdmin(from, to)
  )
}

async function afterDelivered(sql: Sql, order: SupplierOrderRow, actor: Actor) {
  const [{ open }] = await sql.execute(
    `select count(*)::int as open from "shipment" where "supplier_order_id" = ? and "status" <> 'delivered' and "deleted_at" is null`,
    [order.id]
  )
  if (
    Number(open) === 0 &&
    order.status === "shipped" &&
    canMove(order.status, "delivered")
  ) {
    return {
      order: await transition(
        sql,
        order,
        "delivered",
        actor,
        "all_shipments_delivered",
        null
      ),
    }
  }
  return { order }
}

async function afterLost(
  sql: Sql,
  order: SupplierOrderRow,
  status: string,
  shipment_id: string,
  actor: Actor
) {
  const exceptions: ExceptionRequest[] = [
    exceptionFor(order, "shipment_delayed", `shipment_${status}`),
  ]
  if (
    canMove(order.status, "manual_intervention") &&
    order.status !== "submission_pending" &&
    order.status !== "submission_uncertain"
  ) {
    return {
      order: await transition(
        sql,
        order,
        "manual_intervention",
        actor,
        `shipment_${status}`,
        shipment_id
      ),
      exceptions,
    }
  }
  return { order, exceptions }
}

function buildRequest(
  order: SupplierOrderRow,
  items: SupplierOrderItemRow[]
): SupplierOrderRequest {
  return {
    supplier_order_id: order.id,
    order_ref: order.order_id,
    currency: order.currency,
    destination_country: order.destination_country,
    lines: items.map((i) => ({
      line_ref: i.id,
      supplier_variant_ref: i.supplier_variant_ref,
      quantity: i.quantity,
      expected_cost_minor: i.expected_cost_minor,
    })),
  }
}

/**
 * True when a parcel arrives for a supplier order in cancellation_requested
 * or cancelled (B133-06). Such a supplier order cannot move to shipped, and a
 * cancelled one is excluded from fulfilment progress, so the shipment needs
 * an owner decision (refund vs. delivery).
 */
export function shipmentCancelConflict(
  status: SupplierOrderRow["status"]
): boolean {
  return status === "cancellation_requested" || status === "cancelled"
}

/** An uncertain order waits for an admin reconciliation; one open exception per order (dedupe key). */
function awaitingReconciliation(order: SupplierOrderRow): ExceptionRequest {
  return exceptionFor(
    order,
    "supplier_submission_uncertain",
    "awaiting_reconciliation"
  )
}

function exceptionFor(
  order: SupplierOrderRow,
  kind: ExceptionKind,
  reason_code: string
): ExceptionRequest {
  return {
    kind,
    reason_code,
    supplier_order_id: order.id,
    order_id: order.order_id,
    store_id: order.store_id,
  }
}

function event(
  type: string,
  order: SupplierOrderRow,
  idempotency_key: string,
  payload: Record<string, unknown>,
  extraEntity: Record<string, string> = {}
): AcEvent {
  const e: AcEvent = {
    event_id: generateEntityId(undefined, "acevt"),
    type,
    version: 1,
    occurred_at: new Date().toISOString(),
    source: SOURCE,
    store_id: order.store_id,
    correlation_id: order.order_id,
    idempotency_key,
    entity: {
      order_id: order.order_id,
      supplier_order_id: order.id,
      ...extraEntity,
    },
    payload,
  }
  assertEventSafe(e)
  return e
}

export default SupplierOrderModuleService
