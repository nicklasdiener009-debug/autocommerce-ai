import {
  ConnectorError,
  type MetadataSource,
  type PriceSource,
  type ProductSource,
  type ProductUpdateSource,
  type StockSource,
  type SupplierConfig,
  type SupplierConnector,
} from "../contract"
import type { ConnectorOptions } from "./common"
import { createCsvFeedConnector } from "./csv-feed"
import { createJsonFeedConnector } from "./json-feed"
import { createXmlFeedConnector } from "./xml-feed"
import { createRestApiConnector } from "./rest-api"

/**
 * Connector layer entry point (supplier-pipeline.md section 5). Connectors
 * have no database or Medusa container access: they read through the
 * ConnectorContext (safe HTTP client, secret resolver) and return raw
 * records; `createRecordMapper` turns those into canonical candidates.
 * Capability methods exist on a connector only when the supplier declared
 * them and the connector type can serve them (check with `hasStockSource`
 * etc. from contract.ts).
 */
export type AnyConnector = SupplierConnector &
  Partial<
    ProductSource &
      ProductUpdateSource &
      StockSource &
      PriceSource &
      MetadataSource
  >

/** Feed-structure keys of MappingConfig.fields (supplier-pipeline.md v1.1 section 5.2). */
export const RESERVED_FIELD_KEYS = [
  "@items",
  "@stock_items",
  "@price_items",
  "@generated_at",
  "@variants",
  "@list_separator",
] as const

export function connectorFor(
  config: SupplierConfig,
  opts: ConnectorOptions = {}
): AnyConnector {
  const unknown = Object.keys(config.mapping?.fields ?? {}).filter(
    (k) =>
      k.startsWith("@") &&
      !(RESERVED_FIELD_KEYS as readonly string[]).includes(k)
  )
  if (unknown.length) {
    throw new ConnectorError(
      "config_invalid",
      `unknown reserved mapping key: ${unknown[0].slice(0, 40)}`
    )
  }
  switch (config.integration_type) {
    case "csv_feed":
      return createCsvFeedConnector(config, opts)
    case "json_feed":
      return createJsonFeedConnector(config, opts)
    case "xml_feed":
      return createXmlFeedConnector(config, opts)
    case "rest_api":
      return createRestApiConnector(config)
    default:
      throw new ConnectorError("config_invalid", "unknown integration type")
  }
}

export {
  createCsvFeedConnector,
  parseCsvFeed,
  groupRows,
  CSV_ROWS_KEY,
} from "./csv-feed"
export { createJsonFeedConnector, itemsAt } from "./json-feed"
export { createXmlFeedConnector, xmlItemsAt } from "./xml-feed"
export { parseXml } from "./xml"
export {
  createRestApiConnector,
  decodeCursor,
  encodeCursor,
  REST_DEFAULTS,
} from "./rest-api"
export { createRecordMapper, RAW_WARNING, type MapperHooks } from "./mapper"
export { createSecretResolver } from "./secrets"
export { readFeedFile, loadFeed, FEED_MAX_BYTES } from "./feed-source"
export { authHeaders } from "./auth"
export { missingCapabilities, type ConnectorOptions } from "./common"
export { createConnectorContext } from "./context"
export {
  createNormalisingHooks,
  defaultNormalisingHooks,
} from "./normalising-hooks"
export { PIPELINE_NOT_WIRED } from "./mapper"
export {
  isSupplierSecretRef,
  secretRefPrefix,
  RESERVED_SUPPLIER_VARS,
} from "./secrets"
