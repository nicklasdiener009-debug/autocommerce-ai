import {
  ConnectorError,
  type Capabilities,
  type ConnectorContext,
  type Page,
  type PriceSource,
  type ProductSource,
  type RawRecord,
  type StockSource,
  type SupplierConfig,
  type SupplierConnector,
} from "../contract"
import { parseJsonSafe } from "../http"
import {
  checkConnection,
  FEED_MAX_RECORDS,
  singlePage,
  type ConnectorOptions,
} from "./common"
import { csvCapabilities } from "./csv-feed"
import { loadFeed } from "./feed-source"
import { getPath, isPlainObject } from "./paths"

/**
 * `json_feed` connector (supplier-pipeline.md section 5.2): one JSON document
 * (5 MB, depth ≤ 32) with the records at the mapped `@items` path (or the
 * document itself when it is an array). Stock and price records may sit at
 * `@stock_items` / `@price_items`, defaulting to `@items`. `@generated_at`
 * optionally points at the supplier's feed generation time.
 */

/** Extracts the record array; anything but an array of objects is `invalid_response`. */
export function itemsAt(
  doc: unknown,
  path: string | undefined,
  what: string
): RawRecord[] {
  const node = path ? getPath(doc, path) : doc
  if (!Array.isArray(node)) {
    throw new ConnectorError(
      "invalid_response",
      `${what} is not a list at the configured path`
    )
  }
  if (node.length > FEED_MAX_RECORDS) {
    throw new ConnectorError(
      "too_large",
      `${what} has more than ${FEED_MAX_RECORDS} records`
    )
  }
  return node.map((item, i) => {
    if (!isPlainObject(item)) {
      throw new ConnectorError(
        "invalid_response",
        `${what} record ${i + 1} is not an object`
      )
    }
    return { position: i + 1, data: item }
  })
}

export function generatedAt(
  doc: unknown,
  path: string | undefined
): string | undefined {
  if (!path) return undefined
  const v = getPath(doc, path)
  return typeof v === "string" && v.length <= 40 ? v : undefined
}

export function jsonCapabilities(declared: Capabilities): Capabilities {
  return csvCapabilities(declared)
}

export function createJsonFeedConnector(
  supplier: SupplierConfig,
  opts: ConnectorOptions = {}
): SupplierConnector & Partial<ProductSource & StockSource & PriceSource> {
  const env = opts.env ?? process.env
  const caps = jsonCapabilities(supplier.capabilities)

  async function read(ctx: ConnectorContext): Promise<unknown> {
    return parseJsonSafe(await loadFeed(ctx, "json", env), "parse_error")
  }
  const fields = () => supplier.mapping.fields

  async function page(
    ctx: ConnectorContext,
    cursor: string | undefined,
    key: "@items" | "@stock_items" | "@price_items",
    what: string
  ): Promise<Page<RawRecord>> {
    if (cursor !== undefined) return singlePage(ctx, [], cursor)
    const doc = await read(ctx)
    const path = fields()[key] ?? fields()["@items"]
    return singlePage(
      ctx,
      itemsAt(doc, path, what),
      cursor,
      generatedAt(doc, fields()["@generated_at"])
    )
  }

  const connector: SupplierConnector &
    Partial<ProductSource & StockSource & PriceSource> = {
    type: "json_feed",
    capabilities: () => ({ ...caps }),
    validateConnection: (ctx) =>
      checkConnection(ctx, caps, async () => {
        const doc = await read(ctx)
        if (caps.products) itemsAt(doc, fields()["@items"], "products")
        if (caps.stock)
          itemsAt(doc, fields()["@stock_items"] ?? fields()["@items"], "stock")
        if (caps.prices)
          itemsAt(doc, fields()["@price_items"] ?? fields()["@items"], "prices")
      }),
  }
  if (caps.products)
    connector.fetchProducts = (ctx, cursor) =>
      page(ctx, cursor, "@items", "products")
  if (caps.stock)
    connector.fetchStock = (ctx, cursor) =>
      page(ctx, cursor, "@stock_items", "stock")
  if (caps.prices)
    connector.fetchPrices = (ctx, cursor) =>
      page(ctx, cursor, "@price_items", "prices")
  return connector
}
