import { costToleranceMinor } from "../../lib/supplier-orders/money-guards"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import type { OpenExceptionInput } from "../../lib/ops/exception-port"
import {
  resolveGovernance,
  type GovernancePort,
} from "../../lib/ops/governance-port"
import { mailOptionsFromEnv } from "../../modules/notifications/providers/email/options"
import {
  FULFILMENT_TEMPLATES,
  fulfilmentLocale,
  type FulfilmentEmailData,
} from "../../modules/notifications/templates/fulfilment"
import { ORDER_OPS_MODULE } from "../../modules/order-ops"
import type OrderOpsModuleService from "../../modules/order-ops/service"
import type { NoticeRow } from "../../modules/order-ops/service"
import type SupplierOrderModuleService from "../../modules/supplier-order/service"
import type { Actor } from "../../modules/supplier-order/service"
import { screenOrderRisk } from "../post-purchase/flows"
import {
  createSupplierOrdersForOrder,
  submitSupplierOrder,
  syncShipmentsFromSupplier,
} from "../supplier-orders/flows"
import {
  resolveOrderFacts,
  type OrderFactsSource,
} from "../supplier-orders/sources"
import { resolveExceptionPort, supplierOrders } from "../supplier-orders/steps"
import { DEAD } from "./rules"
import { outageSince, type OutageView } from "../../lib/supplier/outage"

/** PIPELINE_MODULES.registry (lib/supplier/orchestrator/wiring.ts); not imported to keep order-ops light. */
const SUPPLIER_REGISTRY_MODULE = "supplier"

/**
 * Everything the order operations flows reach, behind one object so unit
 * tests can pass fakes and the app container wiring stays in one place.
 * Built per call from the Medusa app container (routes, subscribers, jobs):
 * module services cannot reach each other (contract 3).
 */
type Resolver = { resolve: (key: string) => unknown }

export type PreparedNotice =
  | {
      kind: "ready"
      to: string
      template: string
      data: FulfilmentEmailData
      market: string | null
    }
  | { kind: "skip"; reason: string }

export type OrderOpsDeps = {
  store: OrderOpsModuleService
  facts: OrderFactsSource
  supplier: {
    service: SupplierOrderModuleService
    createForOrder(input: {
      order_id: string
      store_id: string
      actor: Actor
    }): ReturnType<typeof createSupplierOrdersForOrder>
    submit(input: {
      supplier_order_id: string
      store_id: string
      actor: Actor
    }): Promise<unknown>
    sync(input: {
      supplier_order_id: string
      store_id: string
    }): Promise<unknown>
    /**
     * B167-04: start of the supplier's current outage, or null. While set,
     * the sweep does not call the connector (no attempt used up). Optional:
     * without it every submission goes ahead as before.
     */
    outage?(supplier_id: string): Promise<Date | null>
  }
  /**
   * Risk screening (contract 4.8, AG-009-03 `screenOrderRisk`). Optional so a
   * deployment or test without the post-purchase module keeps the old
   * "not configured" step; the real deps always provide it.
   */
  risk?: {
    screen(input: {
      order_id: string
      store_id: string
      actor: Actor
    }): Promise<{ decision: string; exception_id?: string | null }>
  }
  /**
   * Units ordered and shipped by Medusa's own fulfilments (manual
   * fulfilment, B111-03); null when the order is not found. Optional: without
   * it the orchestration never takes the manual-fulfilment path.
   */
  manualShipment?(
    order_id: string
  ): Promise<{ ordered: number; shipped: number } | null>
  /** Opens through the ExceptionPort; false when no port is bound or it failed. */
  openException(input: OpenExceptionInput): Promise<boolean>
  governance: GovernancePort
  mail: {
    effectMode(): "live" | "simulation"
    prepare(notice: NoticeRow): Promise<PreparedNotice>
    send(input: {
      to: string
      template: string
      data: Record<string, unknown>
      idempotency_key: string
    }): Promise<void>
    /** Status of Medusa's notification record for that key, null when none exists. */
    lookup(
      idempotency_key: string
    ): Promise<"success" | "failure" | "pending" | null>
  }
  /** One page of ids of Medusa orders created since `since`, oldest first (stable under new inserts). */
  recentOrderIds(
    since: Date,
    page: { skip: number; take: number }
  ): Promise<string[]>
  log(
    level: "info" | "warn",
    event: string,
    fields: Record<string, unknown>
  ): void
  now(): Date
  config: OrderOpsConfig
}

export type OrderOpsConfig = {
  lease_ms: number
  notice_lease_ms: number
  sync_interval_ms: number
  tracking_missing_after_ms: number
  fulfilment_max_age_ms: number
  discovery_window_ms: number
  /** IR-W2-92 M2: `SUPPLIER_COST_TOLERANCE_MINOR` (minor units, default 0). */
  supplier_cost_tolerance_minor?: number
}

function int(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  min: number,
  max: number
) {
  const n = Number(env[name])
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback
}

const DAY_S = 86_400

/** Tunables from the environment, all optional and bounded. */
export function orderOpsConfig(
  env: Record<string, string | undefined> = process.env
): OrderOpsConfig {
  return {
    lease_ms: 120_000,
    notice_lease_ms: 120_000,
    sync_interval_ms:
      int(env, "ORDER_OPS_SYNC_INTERVAL_S", 3_600, 60, DAY_S) * 1000,
    tracking_missing_after_ms:
      int(
        env,
        "ORDER_OPS_TRACKING_MISSING_AFTER_S",
        5 * DAY_S,
        3_600,
        60 * DAY_S
      ) * 1000,
    fulfilment_max_age_ms:
      int(env, "ORDER_OPS_FULFILMENT_MAX_DAYS", 45, 1, 365) * DAY_S * 1000,
    discovery_window_ms:
      int(env, "ORDER_OPS_DISCOVERY_WINDOW_S", 2 * DAY_S, 600, 30 * DAY_S) *
      1000,
    supplier_cost_tolerance_minor: costToleranceMinor(env),
  }
}

type Query = { graph(q: Record<string, unknown>): Promise<{ data: any[] }> }
type Notifications = {
  createNotifications(d: Record<string, unknown>): Promise<unknown>
  listNotifications(
    f: Record<string, unknown>,
    c?: Record<string, unknown>
  ): Promise<any[]>
}

const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/
const SHIPMENT_STATUSES_WITH_PARCEL = new Set(["partially_shipped", "delayed"])

/** Reads the recipient and the minimal notice data from Medusa and the supplier trace at send time. */
async function prepareNotice(
  query: Query,
  supplier: SupplierOrderModuleService,
  n: NoticeRow
): Promise<PreparedNotice> {
  const { data } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "display_id",
      "email",
      "locale",
      "shipping_address.country_code",
    ],
    filters: { id: n.order_id },
  })
  const order = data[0]
  if (!order) return { kind: "skip", reason: "order_not_found" }
  if (typeof order.email !== "string" || !EMAIL.test(order.email))
    return { kind: "skip", reason: "invalid_recipient" }
  const trace = await supplier.getTrace(n.order_id, n.store_id)
  // Parcels of rejected or cancelled supplier orders are never shown (review L1).
  const shipments = trace.supplier_orders
    .filter((so) => !DEAD.has(so.status))
    .flatMap((so) => so.shipments)
    .filter(
      (s) =>
        !SHIPMENT_STATUSES_WITH_PARCEL.has(n.kind) || s.id === n.subject_ref
    )
  const country = order.shipping_address?.country_code
  return {
    kind: "ready",
    to: order.email,
    template: FULFILMENT_TEMPLATES[n.kind],
    market:
      typeof country === "string" && /^[a-z]{2}$/i.test(country)
        ? country.toLowerCase()
        : null,
    data: {
      locale: fulfilmentLocale(order.locale, country),
      display_id: order.display_id ?? "",
      parcels: shipments.map((s) => ({
        carrier_code: s.carrier_code,
        tracking_number: s.tracking_number,
        tracking_url: s.tracking_url,
        estimated_delivery: s.estimated_delivery
          ? new Date(s.estimated_delivery).toISOString()
          : null,
      })),
    },
  }
}

const qty = (v: unknown): number => {
  const n = Number(
    v && typeof v === "object" && "numeric" in (v as object)
      ? (v as { numeric: unknown }).numeric
      : v
  )
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** Ordered vs shipped units from the order's item details (Medusa fulfilments). */
export async function readManualShipment(
  query: Query,
  order_id: string
): Promise<{ ordered: number; shipped: number } | null> {
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "items.quantity", "items.detail.shipped_quantity"],
    filters: { id: order_id },
  })
  const order = data[0]
  if (!order) return null
  let ordered = 0
  let shipped = 0
  for (const item of order.items ?? []) {
    const q = qty(item?.quantity)
    ordered += q
    shipped += Math.min(q, qty(item?.detail?.shipped_quantity))
  }
  return { ordered, shipped }
}

/** The order of a Medusa fulfilment, null when it is not an order's (a return's). */
export async function orderOfFulfillment(
  query: Query,
  fulfillment_id: string
): Promise<string | null> {
  const { data } = await query.graph({
    entity: "order_fulfillment",
    fields: ["order_id"],
    filters: { fulfillment_id },
  })
  const id = data[0]?.order_id
  return typeof id === "string" ? id : null
}

export function orderOpsDeps(
  container: Resolver,
  over: Partial<OrderOpsDeps> = {}
): OrderOpsDeps {
  const resolve = <T>(key: string) => container.resolve(key) as T
  const logger = (() => {
    try {
      return resolve<{ info(m: string): void; warn(m: string): void }>(
        ContainerRegistrationKeys.LOGGER
      )
    } catch {
      return null
    }
  })()
  const supplierService = supplierOrders(container)
  return {
    store: resolve<OrderOpsModuleService>(ORDER_OPS_MODULE),
    facts: resolveOrderFacts(container),
    supplier: {
      service: supplierService,
      createForOrder: (i) => createSupplierOrdersForOrder(container, i),
      submit: (i) => submitSupplierOrder(container, i),
      sync: (i) => syncShipmentsFromSupplier(container, i),
      outage: async (supplier_id) => {
        // Fails open: a registry that cannot be read never holds an order.
        try {
          const registry = resolve<{
            getSupplier(id: string): Promise<unknown>
          }>(SUPPLIER_REGISTRY_MODULE)
          const s = await registry.getSupplier(supplier_id)
          return s ? outageSince(s as OutageView) : null
        } catch {
          return null
        }
      },
    },
    risk: {
      screen: async (i) => (await screenOrderRisk(container, i)).assessment,
    },
    async openException(input) {
      const port = resolveExceptionPort(container)
      if (!port) return false
      try {
        await port.open(input)
        return true
      } catch {
        return false
      }
    },
    governance: resolveGovernance(container),
    mail: {
      effectMode: () =>
        mailOptionsFromEnv(process.env).transport === "smtp"
          ? "live"
          : "simulation",
      prepare: (n) =>
        prepareNotice(
          resolve<Query>(ContainerRegistrationKeys.QUERY),
          supplierService,
          n
        ),
      async send(input) {
        const created = (await resolve<Notifications>(
          Modules.NOTIFICATION
        ).createNotifications({
          to: input.to,
          channel: "email",
          template: input.template,
          data: input.data,
          idempotency_key: input.idempotency_key,
        })) as { status?: string } | undefined
        if (created?.status !== "success")
          throw new MedusaError(
            MedusaError.Types.UNEXPECTED_STATE,
            "ac-mail:not_confirmed"
          )
      },
      async lookup(idempotency_key) {
        const [n] = await resolve<Notifications>(
          Modules.NOTIFICATION
        ).listNotifications({ idempotency_key }, { take: 1 })
        const s = n?.status
        return s === "success" || s === "failure" || s === "pending"
          ? s
          : n
            ? "pending"
            : null
      },
    },
    manualShipment: (order_id) =>
      readManualShipment(
        resolve<Query>(ContainerRegistrationKeys.QUERY),
        order_id
      ),
    async recentOrderIds(since, page) {
      const { data } = await resolve<Query>(
        ContainerRegistrationKeys.QUERY
      ).graph({
        entity: "order",
        fields: ["id"],
        filters: { created_at: { $gte: since } },
        pagination: {
          skip: page.skip,
          take: page.take,
          order: { created_at: "ASC", id: "ASC" },
        },
      })
      return data.map((o) => String(o.id))
    },
    log(level, event, fields) {
      logger?.[level](formatLog("order_ops", event, fields))
    },
    now: () => new Date(),
    config: orderOpsConfig(),
    ...over,
  }
}
