import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import {
  connectorFor,
  createConnectorContext,
  createRecordMapper,
  defaultNormalisingHooks,
} from "../connectors"
import type { SupplierConfig, SupplierStatus } from "../contract"
import { SupplierCatalogueSync } from "../mapping"
import { supplierSyncServices, SyncError } from "../sync"
import { offerFromDb } from "../sync/medusa"
import type { SupplierSyncServices } from "../sync/medusa"
import type { AlertRow, SupplierLookup } from "../sync/ports"
import { medusaContentPort } from "../quality/content"
import {
  RegistryInputError,
  SUPPLIER_PIPELINE_PORTS,
  SyncRequestError,
  unwiredPorts,
  type CostHistorySummary,
  type LinkPort,
  type LinkView,
  type MatchCandidateView,
  type OfferPort,
  type OfferView,
  type PriceAlertView,
  type StockHoldView,
  type SupplierPipelinePorts,
  type SupplierRegistryPort,
} from "./ports"

/**
 * The real B/C/D implementations behind `SupplierPipelinePorts`
 * (supplier-pipeline.md section 2). Only this file imports them; the
 * orchestrator, scheduler and admin routes keep talking to the ports.
 *
 * `resolvePorts` builds these once per container when the `supplier`,
 * `supplier_catalogue` and `supplier_offer` modules are registered. A
 * registration under `supplierPipelinePorts` (tests) still wins.
 */

export const PIPELINE_MODULES = {
  registry: "supplier",
  catalogue: "supplier_catalogue",
  offer: "supplier_offer",
} as const

type RegistryService = {
  getSupplier(id: string): Promise<SupplierConfig>
  listSuppliers(filter?: {
    status?: SupplierStatus[]
  }): Promise<SupplierConfig[]>
  createSupplier(input: unknown): Promise<SupplierConfig>
  updateSupplier(id: string, input: unknown): Promise<SupplierConfig>
  setStatus(
    id: string,
    status: unknown,
    actor?: "operator" | "orchestrator"
  ): Promise<SupplierConfig>
  recordSyncAttempt(
    id: string,
    domain: string,
    attempt: { attempted_at: string; succeeded: boolean; health: any }
  ): Promise<unknown>
  secretStatus(config: SupplierConfig): Promise<Record<string, boolean>>
}

/** The registry's own errors as the admin answers them. */
export function registryError(e: unknown): unknown {
  if ((e as Error)?.name !== "SupplierRegistryError") return e
  const err = e as Error & {
    code: string
    issues?: { path: string; message: string }[]
  }
  switch (err.code) {
    case "invalid": {
      const first = err.issues?.[0]
      return new RegistryInputError(
        first ? `${first.path}: ${first.message}`.slice(0, 300) : err.message
      )
    }
    case "not_found":
      return new SyncRequestError("not_found", "supplier not found", 404)
    case "already_exists":
      return new SyncRequestError(
        "already_exists",
        "supplier already exists",
        409
      )
    case "invalid_transition":
      return new SyncRequestError("invalid_transition", err.message, 409)
    default:
      return e
  }
}

const isNotFound = (e: unknown) =>
  ((e as Error)?.name === "SupplierRegistryError" &&
    (e as { code?: string }).code === "not_found") ||
  (e instanceof MedusaError && e.type === MedusaError.Types.NOT_FOUND)

export function registryPort(svc: RegistryService): SupplierRegistryPort {
  const wrap = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f()
    } catch (e) {
      throw registryError(e)
    }
  }
  return {
    async getSupplier(id) {
      try {
        return await svc.getSupplier(id)
      } catch (e) {
        if (isNotFound(e)) return null
        throw registryError(e)
      }
    },
    listSuppliers: (filter) => wrap(() => svc.listSuppliers(filter ?? {})),
    createSupplier: (input) => wrap(() => svc.createSupplier(input)),
    updateSupplier: (id, input) => wrap(() => svc.updateSupplier(id, input)),
    setStatus: (id, status, actor) =>
      wrap(() => svc.setStatus(id, status, actor ?? "operator")),
    recordSyncAttempt: (id, domain, a) =>
      wrap(async () => {
        await svc.recordSyncAttempt(id, domain, {
          attempted_at: a.attempted_at.toISOString(),
          succeeded: a.succeeded,
          health: a.health,
        })
      }),
    secretStatus: (config) => svc.secretStatus(config),
  }
}

type CatalogueService = {
  listSupplierProductLinks(f: any, c?: any): Promise<any[]>
  listSupplierMatchCandidates(f: any, c?: any): Promise<any[]>
  decideMatchCandidate(
    id: string,
    decision: string,
    by: { actor_id: string }
  ): Promise<any>
}

const isoOrNull = (v: unknown) =>
  v == null ? null : new Date(v as string).toISOString()

/** `supplier_product_link` row → port view (identifiers from `data`). */
export function linkView(row: any): LinkView {
  const data = row.data ?? {}
  const fromData = new Map<string, any>(
    (data.variants ?? []).map((v: any) => [v.external_variant_id, v])
  )
  return {
    id: row.id,
    supplier_id: row.supplier_id,
    external_product_id: row.external_product_id,
    product_id: row.product_id ?? null,
    variants: (row.variants ?? []).map((v: any) => {
      const d = fromData.get(v.external_variant_id) ?? {}
      return {
        external_variant_id: v.external_variant_id,
        variant_id: v.variant_id ?? null,
        sku: v.sku ?? d.sku ?? null,
        gtin: v.gtin ?? d.gtin ?? null,
        mpn: d.mpn ?? null,
        raw_identifiers: d.raw_identifiers ?? null,
      }
    }),
    brand: data.brand ?? null,
    category_ref: data.category_ref ?? null,
    attributes: data.attributes ?? null,
    provenance: row.provenance ?? {},
    last_run_id: row.last_run_id ?? null,
    last_seen_at: isoOrNull(row.last_seen_at),
    quarantine: row.quarantine ?? null,
  }
}

function candidateView(row: any): MatchCandidateView {
  return {
    id: row.id,
    kind: row.kind,
    link_ids: [row.link_a_id, row.link_b_id],
    status: row.status,
    created_at: isoOrNull(row.created_at) ?? undefined,
  }
}

export function linkPort(svc: CatalogueService): LinkPort {
  return {
    async listLinks(supplierId, page) {
      const rows = await svc.listSupplierProductLinks(
        supplierId ? { supplier_id: supplierId } : {},
        { skip: page.skip, take: page.take, order: { id: "ASC" } }
      )
      return rows.map(linkView)
    },
    async getLink(linkId) {
      const [row] = await svc.listSupplierProductLinks(
        { id: linkId },
        { take: 1 }
      )
      return row ? linkView(row) : null
    },
    async listMatchCandidates(filter) {
      const rows = await svc.listSupplierMatchCandidates(
        filter.status ? { status: filter.status } : {},
        { take: filter.take, order: { created_at: "DESC" } }
      )
      return rows.map(candidateView)
    },
    async decideMatchCandidate(id, decision, by) {
      try {
        return candidateView(await svc.decideMatchCandidate(id, decision, by))
      } catch (e) {
        // Unknown id: the port answers null (admin 404), AG-004-04 note.
        if (e instanceof MedusaError && e.type === MedusaError.Types.NOT_FOUND)
          return null
        throw e
      }
    },
  }
}

type OfferService = {
  listSupplierOffers(f: any, c?: any): Promise<any[]>
  listSupplierCostHistories(f: any, c?: any): Promise<any[]>
  listSupplierPriceAlerts(f: any, c?: any): Promise<any[]>
  listSupplierStockHolds(f: any, c?: any): Promise<any[]>
}

const isoTime = (v: unknown): string | null =>
  v instanceof Date
    ? v.toISOString()
    : typeof v === "string" && v
      ? new Date(v).toISOString()
      : null

export function stockHoldView(row: any): StockHoldView {
  return {
    id: row.id,
    supplier_id: row.supplier_id,
    type: "stock_mass_zero",
    status: row.status,
    resolution: row.resolution ?? null,
    run_id: row.run_id,
    previously_in_stock: Number(row.previously_in_stock),
    would_zero: Number(row.would_zero),
    threshold_bp: Number(row.threshold_bp),
    min_skus: Number(row.min_skus),
    acknowledged_at: isoTime(row.acknowledged_at),
    acknowledged_by: row.acknowledged_by ?? null,
    closed_run_id: row.closed_run_id ?? null,
    ...(row.created_at ? { created_at: isoTime(row.created_at)! } : {}),
  }
}

const money = (currency: unknown, amount: unknown) =>
  typeof currency === "string" && typeof amount === "string"
    ? { currency, amount_minor: amount }
    : null

export function alertView(row: AlertRow & { created_at?: unknown }) {
  const view: PriceAlertView = {
    id: row.id,
    supplier_id: row.supplier_id,
    external_variant_id: row.external_variant_id,
    type: row.type,
    status: row.status,
    pending_cost: row.pending
      ? money(row.pending.currency, row.pending.amount_minor)
      : null,
    current_cost: money(row.old_currency, row.old_amount_minor),
    change_bp:
      row.change_bp != null && Number.isSafeInteger(Number(row.change_bp))
        ? Number(row.change_bp)
        : null,
  }
  const created = isoOrNull(row.created_at)
  if (created) view.created_at = created
  return view
}

export function offerPort(
  svc: OfferService,
  services: () => Promise<SupplierSyncServices>
): OfferPort {
  return {
    async listOffers(supplierId, externalVariantIds) {
      const filter: Record<string, unknown> = { supplier_id: supplierId }
      if (externalVariantIds) {
        if (!externalVariantIds.length) return []
        filter.external_variant_id = externalVariantIds
      }
      const rows = await svc.listSupplierOffers(filter, { take: null })
      return rows.map((r): OfferView => {
        const o = offerFromDb(r)
        return {
          supplier_id: o.supplier_id,
          external_variant_id: o.external_variant_id,
          variant_id: o.variant_id,
          stock_state: o.stock_state,
          quantity: o.stock_quantity,
          stock_observed_at: o.stock_observed_at,
          stock_stale: o.stock_stale,
          cost: money(o.cost_currency, o.cost_amount_minor),
          cost_includes_vat: o.cost_includes_vat,
          cost_status: o.cost_status,
          cost_observed_at: o.cost_observed_at,
          rrp: money(o.rrp_currency, o.rrp_amount_minor),
        }
      })
    },
    async costHistorySummary(supplierId, externalVariantIds) {
      const out: Record<string, CostHistorySummary> = {}
      if (!externalVariantIds.length) return out
      const rows = await svc.listSupplierCostHistories(
        { supplier_id: supplierId, external_variant_id: externalVariantIds },
        { take: null, order: { created_at: "ASC" } }
      )
      for (const r of rows) {
        const s = (out[r.external_variant_id] ??= {
          changes: 0,
          last_change_at: null,
          min_amount_minor: null,
          max_amount_minor: null,
          currency: null,
        })
        s.changes += 1
        s.last_change_at = isoOrNull(r.created_at)
        if (s.currency !== r.new_currency) {
          // Amounts in another currency are not comparable: start again.
          s.currency = r.new_currency
          s.min_amount_minor = s.max_amount_minor = r.new_amount_minor
          continue
        }
        const n = BigInt(r.new_amount_minor)
        if (n < BigInt(s.min_amount_minor!))
          s.min_amount_minor = r.new_amount_minor
        if (n > BigInt(s.max_amount_minor!))
          s.max_amount_minor = r.new_amount_minor
      }
      return out
    },
    async listPriceAlerts(filter) {
      const f: Record<string, unknown> = {}
      if (filter.status) f.status = filter.status
      if (filter.supplier_id) f.supplier_id = filter.supplier_id
      const rows = await svc.listSupplierPriceAlerts(f, {
        take: filter.take,
        order: { created_at: "DESC" },
      })
      const acknowledged = rows.filter((row) => row.status === "acknowledged")
      const currentCosts = new Map<string, ReturnType<typeof money>>()
      for (const supplierId of [
        ...new Set(acknowledged.map((row) => row.supplier_id)),
      ]) {
        const supplierRows = acknowledged.filter(
          (row) => row.supplier_id === supplierId
        )
        const offers = await svc.listSupplierOffers(
          {
            supplier_id: supplierId,
            external_variant_id: supplierRows.map(
              (row) => row.external_variant_id
            ),
          },
          { take: null }
        )
        for (const offer of offers) {
          currentCosts.set(
            `${offer.supplier_id}:${offer.external_variant_id}`,
            money(offer.cost_currency, offer.cost_amount_minor)
          )
        }
      }
      return rows.map((row) => {
        const view = alertView(row)
        if (row.status === "acknowledged") {
          view.current_cost =
            currentCosts.get(`${row.supplier_id}:${row.external_variant_id}`) ??
            null
        }
        return view
      })
    },
    async listStockHolds(filter) {
      const f: Record<string, unknown> = {}
      if (filter.status) f.status = filter.status
      if (filter.supplier_id) f.supplier_id = filter.supplier_id
      const rows = await svc.listSupplierStockHolds(f, {
        take: filter.take,
        order: { created_at: "DESC" },
      })
      return rows.map(stockHoldView)
    },
    async acknowledgeStockHold(id, actor) {
      const [row] = await svc.listSupplierStockHolds({ id }, { take: 1 })
      if (!row) return null
      const hold = await (await services()).stock.acknowledgeHold(id, actor)
      return stockHoldView(hold)
    },
    async acknowledgePriceAlert(id, decision, actor) {
      try {
        await (await services()).cost.acknowledgeAlert(id, decision, actor)
      } catch (e) {
        if (e instanceof SyncError && e.code === "alert_not_found") return null
        throw e
      }
      const [row] = await svc.listSupplierPriceAlerts({ id }, { take: 1 })
      if (!row) return null
      const view = alertView(row)
      // The alert keeps the event-time old cost. After accepting, the current
      // cost is the value now stored on the offer; after rejecting it remains
      // the previous value. Return the actual current offer in either case.
      const [offerRow] = await svc.listSupplierOffers(
        {
          supplier_id: row.supplier_id,
          external_variant_id: row.external_variant_id,
        },
        { take: 1 }
      )
      const offer = offerRow ? offerFromDb(offerRow) : null
      view.current_cost = offer
        ? money(offer.cost_currency, offer.cost_amount_minor)
        : null
      return view
    },
  }
}

const builtPorts = new WeakMap<object, SupplierPipelinePorts>()

/**
 * The ports for this container: a registration under
 * `supplierPipelinePorts` (tests) wins; otherwise the real implementations
 * once B, C and D are registered; otherwise every call fails with
 * `pipeline_not_wired`.
 */
export function resolvePorts(
  container: MedusaContainer
): SupplierPipelinePorts {
  const c = container as unknown as {
    hasRegistration?(key: string): boolean
    resolve(key: string): unknown
  }
  if (c.hasRegistration?.(SUPPLIER_PIPELINE_PORTS)) {
    return c.resolve(SUPPLIER_PIPELINE_PORTS) as SupplierPipelinePorts
  }
  if (!pipelineModulesRegistered(container)) return unwiredPorts()
  let ports = builtPorts.get(container)
  if (!ports) {
    ports = buildPipelinePorts(container)
    builtPorts.set(container, ports)
  }
  return ports
}

/** True when B, C and D are registered in this container. */
export function pipelineModulesRegistered(container: MedusaContainer) {
  const c = container as unknown as { hasRegistration?(k: string): boolean }
  return Object.values(PIPELINE_MODULES).every(
    (k) => c.hasRegistration?.(k) === true
  )
}

/** The real ports over the registered modules (built once per container). */
export function buildPipelinePorts(
  container: MedusaContainer
): SupplierPipelinePorts {
  const registry = registryPort(container.resolve(PIPELINE_MODULES.registry))
  // The stock/cost services look up settings through the same registry
  // adapter, so an unknown supplier is `null` (their SyncError
  // `supplier_not_found`), never the registry's own error.
  const suppliers: SupplierLookup = {
    getSupplier: (id) => registry.getSupplier(id),
  }
  let built: Promise<SupplierSyncServices> | null = null
  const services = () => {
    // The stock location is resolved on first use; a failure is retried.
    built ??= supplierSyncServices(container, { suppliers }).catch((e) => {
      built = null
      throw e
    })
    return built
  }
  const hooks = defaultNormalisingHooks()
  return {
    registry,
    connectorFor: (config) => connectorFor(config),
    // Security M1: every run gets the supplier's own rate limiter, the
    // supplier-bound secret resolver and the run's AbortSignal.
    connectorContext: (input) => createConnectorContext(input),
    mapperFor: () => createRecordMapper(hooks),
    catalogue: new SupplierCatalogueSync(container, {
      rules: async (id) => {
        const s = await registry.getSupplier(id)
        return s
          ? {
              currencies: s.currencies,
              categories: s.categories,
              attribute_keys: s.mapping.attribute_keys,
            }
          : null
      },
    }),
    stock: {
      applyStock: async (...a) => (await services()).stock.applyStock(...a),
      markStale: async (...a) => (await services()).stock.markStale(...a),
    },
    cost: {
      applyCosts: async (...a) => (await services()).cost.applyCosts(...a),
      markStale: async (...a) => (await services()).cost.markStale(...a),
    },
    links: linkPort(container.resolve(PIPELINE_MODULES.catalogue)),
    offers: offerPort(container.resolve(PIPELINE_MODULES.offer), services),
    content: medusaContentPort(container),
  }
}
