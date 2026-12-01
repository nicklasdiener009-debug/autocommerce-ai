import {
  CsvParseError,
  parseCsv,
} from "../../../modules/catalogue-import/lib/csv"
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
import {
  checkConnection,
  FEED_MAX_RECORDS,
  NO_CAPABILITIES,
  singlePage,
  type ConnectorOptions,
} from "./common"
import { loadFeed } from "./feed-source"

/**
 * `csv_feed` connector (supplier-pipeline.md section 5.2): RFC 4180, UTF-8
 * (BOM allowed), header row required, column names from MappingConfig.
 * Reuses the catalogue importer's dependency-free CSV parser (a pure file).
 * A malformed file fails as a whole with `parse_error`: a broken CSV is not
 * trusted row by row.
 *
 * Product pages group rows by the mapped `external_product_id` column (first
 * appearance order) into one record with the rows under `@rows`, so a
 * one-row-per-variant CSV yields one product with several variants. Stock
 * and price pages return one record per row.
 */

export const CSV_ROWS_KEY = "@rows"

export type ParsedCsv = { header: string[]; records: RawRecord[] }

export function parseCsvFeed(text: string): ParsedCsv {
  let rows
  try {
    rows = parseCsv(text)
  } catch (e) {
    const line = e instanceof CsvParseError ? ` (line ${e.line})` : ""
    throw new ConnectorError("parse_error", `CSV is malformed${line}`)
  }
  if (!rows.length)
    throw new ConnectorError("parse_error", "CSV has no header row")
  const header = rows[0].cells.map((c) => c.trim())
  if (header.some((h) => h === ""))
    throw new ConnectorError(
      "parse_error",
      "CSV header has an empty column name"
    )
  if (new Set(header).size !== header.length) {
    throw new ConnectorError(
      "parse_error",
      "CSV header has duplicate column names"
    )
  }
  if (rows.length - 1 > FEED_MAX_RECORDS) {
    throw new ConnectorError(
      "too_large",
      `CSV has more than ${FEED_MAX_RECORDS} rows`
    )
  }
  const records: RawRecord[] = []
  for (const row of rows.slice(1)) {
    if (row.cells.length !== header.length) {
      throw new ConnectorError(
        "parse_error",
        `CSV line ${row.line} has ${row.cells.length} cells, header has ${header.length}`
      )
    }
    const data: Record<string, unknown> = Object.create(null)
    header.forEach((h, i) => {
      data[h] = row.cells[i]
    })
    records.push({ position: row.line, data: { ...data } })
  }
  return { header, records }
}

/** Mapped columns (not `@` structure keys) missing from the header. */
export function missingColumns(
  mapping: SupplierConfig["mapping"],
  header: string[]
): string[] {
  const have = new Set(header)
  return Object.entries(mapping.fields)
    .filter(([k, col]) => !k.startsWith("@") && !have.has(col))
    .map(([, col]) => col)
}

export function groupRows(
  records: RawRecord[],
  idColumn: string | undefined
): RawRecord[] {
  if (!idColumn) return records
  const groups = new Map<string, RawRecord>()
  const out: RawRecord[] = []
  for (const r of records) {
    const id = r.data[idColumn]
    const key =
      typeof id === "string" && id.trim() !== "" ? id.trim() : undefined
    const existing = key !== undefined ? groups.get(key) : undefined
    if (existing) {
      ;(existing.data[CSV_ROWS_KEY] as Record<string, unknown>[]).push(r.data)
      continue
    }
    const grouped: RawRecord = {
      position: r.position,
      data: { ...r.data, [CSV_ROWS_KEY]: [r.data] },
    }
    if (key !== undefined) groups.set(key, grouped)
    out.push(grouped)
  }
  return out
}

export function csvCapabilities(declared: Capabilities): Capabilities {
  return {
    ...NO_CAPABILITIES,
    products: declared.products,
    stock: declared.stock,
    stock_full_snapshot: declared.stock && declared.stock_full_snapshot,
    prices: declared.prices,
    prices_full_snapshot: declared.prices && declared.prices_full_snapshot,
    content: declared.content,
    images: declared.images,
  }
}

export function createCsvFeedConnector(
  supplier: SupplierConfig,
  opts: ConnectorOptions = {}
): SupplierConnector & Partial<ProductSource & StockSource & PriceSource> {
  const env = opts.env ?? process.env
  const caps = csvCapabilities(supplier.capabilities)

  async function read(ctx: ConnectorContext): Promise<ParsedCsv> {
    const parsed = parseCsvFeed(await loadFeed(ctx, "csv", env))
    const missing = missingColumns(ctx.supplier.mapping, parsed.header)
    if (missing.length) {
      throw new ConnectorError(
        "parse_error",
        `CSV lacks mapped columns: ${missing
          .slice(0, 10)
          .map((c) => c.slice(0, 40))
          .join(", ")}`
      )
    }
    return parsed
  }

  const connector: SupplierConnector &
    Partial<ProductSource & StockSource & PriceSource> = {
    type: "csv_feed",
    capabilities: () => ({ ...caps }),
    validateConnection: (ctx) =>
      checkConnection(ctx, caps, async () => void (await read(ctx))),
  }
  if (caps.products) {
    connector.fetchProducts = async (ctx, cursor): Promise<Page<RawRecord>> => {
      if (cursor !== undefined) return singlePage(ctx, [], cursor)
      const { records } = await read(ctx)
      return singlePage(
        ctx,
        groupRows(records, ctx.supplier.mapping.fields.external_product_id),
        cursor
      )
    }
  }
  if (caps.stock) {
    connector.fetchStock = async (ctx, cursor) =>
      cursor !== undefined
        ? singlePage(ctx, [], cursor)
        : singlePage(ctx, (await read(ctx)).records, cursor)
  }
  if (caps.prices) {
    connector.fetchPrices = async (ctx, cursor) =>
      cursor !== undefined
        ? singlePage(ctx, [], cursor)
        : singlePage(ctx, (await read(ctx)).records, cursor)
  }
  return connector
}
