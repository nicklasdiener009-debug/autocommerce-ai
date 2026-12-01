import type { ConnectorContext, SafeLogger, SupplierConfig } from "../contract"
import { createSafeHttpClient, supplierHostsOf } from "../http"
import { createSecretResolver } from "./secrets"

/**
 * Builds the ConnectorContext for one run (supplier-pipeline.md section 5):
 * a safe HTTP client bound to the supplier's rate limit, the env-var secret
 * resolver and a codes-only logger. The orchestrator (AG-004-06) calls this.
 */
export function createConnectorContext(input: {
  supplier: SupplierConfig
  run_id: string
  logger: SafeLogger
  signal?: AbortSignal
  upload?: string
  env?: Record<string, string | undefined>
  now?: () => Date
}): ConnectorContext {
  const env = input.env ?? process.env
  const signal = input.signal ?? new AbortController().signal
  return {
    supplier: input.supplier,
    resolveSecret: createSecretResolver(env, input.supplier.id),
    http: createSafeHttpClient({
      supplierId: input.supplier.id,
      rateLimit: input.supplier.rate_limit,
      env,
      logger: input.logger,
      signal,
      supplierHosts: {
        api: supplierHostsOf(input.supplier, "api"),
        feed: supplierHostsOf(input.supplier, "feed"),
      },
    }),
    logger: input.logger,
    signal,
    now: input.now ?? (() => new Date()),
    run_id: input.run_id,
    ...(input.upload !== undefined ? { upload: input.upload } : {}),
  }
}
