import { acEnvironment } from "../ops/governance-port"
import { SimulationSupplierOrderConnector } from "./simulation"
import type { SupplierOrderConnector } from "./types"

/**
 * Which connector serves a supplier. Resolved in the app container (routes,
 * workflow steps) under SUPPLIER_ORDER_CONNECTORS_KEY; when nothing is
 * registered, outside production every supplier is served by one
 * process-wide simulation connector, and in production by none (so no
 * supplier order can be created or sent). No live connector exists in this
 * programme (contract 4.3).
 */
export interface ConnectorRegistry {
  forSupplier(supplier_id: string): SupplierOrderConnector | null
  byId(connector_id: string): SupplierOrderConnector | null
}

export const SUPPLIER_ORDER_CONNECTORS_KEY = "acSupplierOrderConnectors"

let shared: SimulationSupplierOrderConnector | null = null

/** The process-wide simulation connector used by the default registry. */
export function sharedSimulationConnector(): SimulationSupplierOrderConnector {
  shared ??= new SimulationSupplierOrderConnector()
  return shared
}

export function singleConnectorRegistry(
  connector: SupplierOrderConnector
): ConnectorRegistry {
  return {
    forSupplier: () => connector,
    byId: (id) => (id === connector.id ? connector : null),
  }
}

export const NO_CONNECTORS: ConnectorRegistry = {
  forSupplier: () => null,
  byId: () => null,
}

export function defaultConnectorRegistry(
  env: Record<string, string | undefined> = process.env
): ConnectorRegistry {
  const environment = acEnvironment(env)
  return environment === "production" || environment === "misconfigured"
    ? NO_CONNECTORS
    : singleConnectorRegistry(sharedSimulationConnector())
}

type Resolver = { resolve: (key: string) => unknown }

function isRegistry(v: unknown): v is ConnectorRegistry {
  const r = v as Partial<ConnectorRegistry> | null
  return (
    !!r && typeof r.forSupplier === "function" && typeof r.byId === "function"
  )
}

/** The registered registry, else the default for this environment. */
export function resolveConnectors(container: Resolver): ConnectorRegistry {
  try {
    const candidate = container.resolve(SUPPLIER_ORDER_CONNECTORS_KEY)
    if (isRegistry(candidate)) return candidate
  } catch {
    // not registered
  }
  return defaultConnectorRegistry()
}
