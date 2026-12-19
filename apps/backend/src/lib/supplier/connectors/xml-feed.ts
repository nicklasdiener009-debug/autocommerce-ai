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
import { checkConnection, singlePage, type ConnectorOptions } from "./common"
import { csvCapabilities } from "./csv-feed"
import { loadFeed } from "./feed-source"
import { generatedAt, itemsAt } from "./json-feed"
import { getPath, isPlainObject } from "./paths"
import { parseXml } from "./xml"

/**
 * `xml_feed` connector (B148-02): one XML document read with the safe
 * parser in xml.ts, then mapped exactly like a JSON feed. MappingConfig
 * paths start at the root element, e.g. `@items: "catalog.product"`,
 * `sku: "sku"`, `gtin: "@ean"` (attribute), `title.nl-NL: "name.#text"`.
 * A list with one element is not repeated in XML, so a single record at the
 * items path is read as a list of one.
 */

export function xmlCapabilities(declared: Capabilities): Capabilities {
  return csvCapabilities(declared)
}

/** Records at `path`: an element list, or one element as a list of one. */
export function xmlItemsAt(
  doc: unknown,
  path: string | undefined,
  what: string
): RawRecord[] {
  if (!path)
    throw new ConnectorError(
      "config_invalid",
      `${what}: an XML feed needs the @items path`
    )
  const node = getPath(doc, path)
  if (node === "" || node === undefined) return itemsAt([], undefined, what)
  return itemsAt(isPlainObject(node) ? [node] : node, undefined, what)
}

export function createXmlFeedConnector(
  supplier: SupplierConfig,
  opts: ConnectorOptions = {}
): SupplierConnector & Partial<ProductSource & StockSource & PriceSource> {
  const env = opts.env ?? process.env
  const caps = xmlCapabilities(supplier.capabilities)
  const fields = () => supplier.mapping.fields

  async function read(ctx: ConnectorContext): Promise<unknown> {
    return parseXml(await loadFeed(ctx, "xml", env))
  }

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
      xmlItemsAt(doc, path, what),
      cursor,
      generatedAt(doc, fields()["@generated_at"])
    )
  }

  const connector: SupplierConnector &
    Partial<ProductSource & StockSource & PriceSource> = {
    type: "xml_feed",
    capabilities: () => ({ ...caps }),
    validateConnection: (ctx) =>
      checkConnection(ctx, caps, async () => {
        const doc = await read(ctx)
        if (caps.products) xmlItemsAt(doc, fields()["@items"], "products")
        if (caps.stock)
          xmlItemsAt(
            doc,
            fields()["@stock_items"] ?? fields()["@items"],
            "stock"
          )
        if (caps.prices)
          xmlItemsAt(
            doc,
            fields()["@price_items"] ?? fields()["@items"],
            "prices"
          )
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
