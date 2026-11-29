import {
  ConnectorError,
  type Capabilities,
  type ConnectionCheck,
  type ConnectorContext,
  type Page,
  type RawRecord,
} from "../contract"

export const FEED_MAX_RECORDS = 50_000

export type ConnectorOptions = {
  /** Environment for SUPPLIER_FEED_DIR (defaults to process.env). */
  env?: Record<string, string | undefined>
}

export const NO_CAPABILITIES: Capabilities = {
  products: false,
  product_updates: false,
  stock: false,
  stock_full_snapshot: false,
  prices: false,
  prices_full_snapshot: false,
  content: false,
  images: false,
  metadata: false,
}

/** Declared capabilities the connector cannot serve. */
export function missingCapabilities(
  declared: Capabilities,
  actual: Capabilities
): string[] {
  return (Object.keys(declared) as (keyof Capabilities)[]).filter(
    (k) => declared[k] && !actual[k]
  )
}

/** Shared connection-check wrapper: capability gaps first, then the probe. */
export async function checkConnection(
  ctx: ConnectorContext,
  actual: Capabilities,
  probe: () => Promise<void>
): Promise<ConnectionCheck> {
  const missing = missingCapabilities(ctx.supplier.capabilities, actual)
  if (missing.length) {
    return {
      ok: false,
      code: "capability_missing",
      message: `connector cannot provide: ${missing.join(", ")}`,
      capabilities: actual,
    }
  }
  try {
    await probe()
    return { ok: true, capabilities: actual }
  } catch (e) {
    if (e instanceof ConnectorError) {
      return {
        ok: false,
        code: e.code,
        message: e.message,
        capabilities: actual,
      }
    }
    return {
      ok: false,
      code: "invalid_response",
      message: "connection check failed",
      capabilities: actual,
    }
  }
}

/** A single-page feed result; a resume cursor past the only page yields nothing. */
export function singlePage(
  ctx: ConnectorContext,
  items: RawRecord[],
  cursor: string | undefined,
  feedGeneratedAt?: string
): Page<RawRecord> {
  if (cursor !== undefined)
    return { items: [], checkpoint: { run_id: ctx.run_id } }
  if (!items.length && !ctx.supplier.mapping.empty_feed_valid) {
    throw new ConnectorError("empty_feed", "feed contains no records")
  }
  return {
    items,
    checkpoint: { run_id: ctx.run_id },
    ...(feedGeneratedAt ? { feed_generated_at: feedGeneratedAt } : {}),
  }
}
