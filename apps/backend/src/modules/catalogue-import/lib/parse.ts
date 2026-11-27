import { CsvParseError, parseCsv, type CsvRow } from "./csv"
import { FEED_FORMAT, LIMITS, type RecordError } from "./schema"

/**
 * Parse step (catalogue-import.md section 6.1): CSV or JSON text to the
 * canonical envelope with one raw item per product. Validation happens later
 * (validate.ts); here only structure problems are reported.
 */

export type FeedFormat = "csv" | "json"

export type FatalError = { code: string; message: string; line?: number }

export type RawItem = {
  index: number
  /** External id as written in the source (may be invalid). */
  external_id: string
  raw: unknown
  errors: RecordError[]
}

export type ParsedFeed = {
  format: FeedFormat
  envelope: unknown
  items: RawItem[]
}

export class FeedParseError extends Error {
  constructor(public readonly fatal: FatalError) {
    super(fatal.message)
    this.name = "FeedParseError"
  }
}

export function detectFormat(
  explicit: string | undefined,
  filename?: string
): FeedFormat {
  const f = (explicit ?? "").toLowerCase()
  if (f === "csv" || f === "json") return f
  if (f) {
    throw new FeedParseError({
      code: "unsupported_format",
      message: "format must be csv or json",
    })
  }
  if (filename && /\.csv$/i.test(filename)) return "csv"
  if (filename && /\.json$/i.test(filename)) return "json"
  throw new FeedParseError({
    code: "unsupported_format",
    message: "format must be csv or json",
  })
}

export function parseFeed(content: string, format: FeedFormat): ParsedFeed {
  if (typeof content !== "string" || content.length === 0) {
    throw new FeedParseError({ code: "empty_file", message: "file is empty" })
  }
  if (Buffer.byteLength(content, "utf8") > LIMITS.fileBytes) {
    throw new FeedParseError({
      code: "file_too_large",
      message: `file exceeds ${LIMITS.fileBytes} bytes`,
    })
  }
  if (content.includes("�")) {
    throw new FeedParseError({
      code: "invalid_encoding",
      message: "file is not valid UTF-8",
    })
  }
  return format === "json" ? parseJson(content) : parseCsvFeed(content)
}

function parseJson(content: string): ParsedFeed {
  let data: unknown
  try {
    data = JSON.parse(
      content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
    )
  } catch {
    throw new FeedParseError({
      code: "parse_error",
      message: "file is not valid JSON",
    })
  }
  const products =
    data && typeof data === "object" && Array.isArray((data as any).products)
      ? ((data as any).products as unknown[])
      : []
  return {
    format: "json",
    envelope: data,
    items: products.map((raw, index) => ({
      index,
      external_id:
        raw && typeof (raw as any).external_id === "string"
          ? (raw as any).external_id
          : `#${index}`,
      raw,
      errors: [],
    })),
  }
}

// ---------------------------------------------------------------- CSV

const PRODUCT_COLUMNS = [
  "handle",
  "status",
  "category",
  "images",
  "title_de",
  "subtitle_de",
  "description_de",
  "title_nl",
  "subtitle_nl",
  "description_nl",
] as const
const OPTION_COLUMNS = [1, 2, 3].flatMap((n) => [
  `option${n}_name_de`,
  `option${n}_name_nl`,
  `option${n}_value_de`,
  `option${n}_value_nl`,
])
export const CSV_COLUMNS = [
  "source_id",
  "external_product_id",
  ...PRODUCT_COLUMNS,
  "external_variant_id",
  "sku",
  "variant_title_de",
  "variant_title_nl",
  ...OPTION_COLUMNS,
  "currency",
  "price",
  "stock",
]
const REQUIRED_COLUMNS = [
  "source_id",
  "external_product_id",
  "images",
  "title_de",
  "description_de",
  "external_variant_id",
  "sku",
  "variant_title_de",
  "variant_title_nl",
  "option1_name_de",
  "option1_name_nl",
  "option1_value_de",
  "option1_value_nl",
  "currency",
  "price",
  "stock",
]

type Row = { line: number; get(col: string): string }

function parseCsvFeed(content: string): ParsedFeed {
  let rows: CsvRow[]
  try {
    rows = parseCsv(content)
  } catch (e) {
    if (e instanceof CsvParseError) {
      throw new FeedParseError({
        code: "parse_error",
        message: `malformed CSV: ${e.message}`,
        line: e.line,
      })
    }
    throw e
  }
  if (rows.length === 0) {
    throw new FeedParseError({ code: "empty_file", message: "file is empty" })
  }
  const header = rows[0].cells.map((c) => c.trim())
  const unknown = header.filter((h) => !CSV_COLUMNS.includes(h))
  if (unknown.length) {
    throw new FeedParseError({
      code: "unknown_column",
      message: `unknown column(s): ${unknown.slice(0, 5).join(", ")}`,
      line: 1,
    })
  }
  const dup = header.find((h, i) => header.indexOf(h) !== i)
  if (dup) {
    throw new FeedParseError({
      code: "duplicate_column",
      message: `duplicate column: ${dup}`,
      line: 1,
    })
  }
  const missing = REQUIRED_COLUMNS.filter((c) => !header.includes(c))
  if (missing.length) {
    throw new FeedParseError({
      code: "missing_column",
      message: `missing column(s): ${missing.join(", ")}`,
      line: 1,
    })
  }
  const body = rows.slice(1)
  if (body.length > LIMITS.variantsTotal) {
    throw new FeedParseError({
      code: "too_many_rows",
      message: `more than ${LIMITS.variantsTotal} rows`,
    })
  }
  const col = new Map(header.map((h, i) => [h, i]))
  const asRow = (r: CsvRow): Row => ({
    line: r.line,
    get: (c) => {
      const i = col.get(c)
      return i === undefined ? "" : (r.cells[i] ?? "").trim()
    },
  })

  for (const r of body) {
    if (r.cells.length !== header.length) {
      throw new FeedParseError({
        code: "parse_error",
        message: `row has ${r.cells.length} cells, header has ${header.length}`,
        line: r.line,
      })
    }
  }

  const sources = new Set(body.map((r) => asRow(r).get("source_id")))
  if (sources.size > 1) {
    throw new FeedParseError({
      code: "mixed_source",
      message: "source_id must be the same on every row",
    })
  }

  // Group rows by product, keeping first-seen order.
  const groups = new Map<string, Row[]>()
  for (const r of body) {
    const row = asRow(r)
    const key = row.get("external_product_id")
    const list = groups.get(key) ?? []
    list.push(row)
    groups.set(key, list)
  }

  const items: RawItem[] = []
  let index = 0
  for (const [externalId, group] of groups) {
    const id = externalId || `#${index}`
    items.push({ index, external_id: id, ...rowsToProduct(id, group) })
    index++
  }

  return {
    format: "csv",
    envelope: {
      format: FEED_FORMAT,
      source: { id: [...sources][0] ?? "" },
      products: items.map((i) => i.raw),
    },
    items,
  }
}

const opt = (s: string) => (s === "" ? undefined : s)

function rowsToProduct(
  externalId: string,
  rows: Row[]
): { raw: unknown; errors: RecordError[] } {
  const errors: RecordError[] = []
  const first = rows[0]
  for (const row of rows.slice(1)) {
    for (const c of PRODUCT_COLUMNS) {
      if (row.get(c) !== first.get(c)) {
        errors.push({
          external_id: externalId,
          path: `line ${row.line}: ${c}`,
          code: "inconsistent_product_field",
          message: `${c} differs from line ${first.line} of the same product`,
        })
      }
    }
  }

  // Options: names from the first row; values collected across rows.
  const options: {
    title: { "de-DE": string; "nl-NL": string }
    values: { "de-DE": string; "nl-NL": string }[]
  }[] = []
  for (const n of [1, 2, 3]) {
    const nameDe = first.get(`option${n}_name_de`)
    if (!nameDe) continue
    const nameNl = first.get(`option${n}_name_nl`)
    const values = new Map<string, string>()
    for (const row of rows) {
      if (
        row.get(`option${n}_name_de`) !== nameDe ||
        row.get(`option${n}_name_nl`) !== nameNl
      ) {
        errors.push({
          external_id: externalId,
          path: `line ${row.line}: option${n}_name`,
          code: "inconsistent_option",
          message: `option ${n} name differs between rows of the same product`,
        })
      }
      const de = row.get(`option${n}_value_de`)
      const nl = row.get(`option${n}_value_nl`)
      if (values.has(de) && values.get(de) !== nl) {
        errors.push({
          external_id: externalId,
          path: `line ${row.line}: option${n}_value_nl`,
          code: "inconsistent_option",
          message: `option ${n} value "${de}" has two Dutch labels`,
        })
      }
      values.set(de, nl)
    }
    options.push({
      title: { "de-DE": nameDe, "nl-NL": nameNl },
      values: [...values].map(([de, nl]) => ({ "de-DE": de, "nl-NL": nl })),
    })
  }

  const content: Record<string, unknown> = {
    "de-DE": {
      title: first.get("title_de"),
      subtitle: opt(first.get("subtitle_de")),
      description: first.get("description_de"),
    },
  }
  if (first.get("title_nl") || first.get("description_nl")) {
    content["nl-NL"] = {
      title: first.get("title_nl"),
      subtitle: opt(first.get("subtitle_nl")),
      description: first.get("description_nl"),
    }
  }

  const raw = {
    external_id: externalId,
    handle: opt(first.get("handle")),
    status: opt(first.get("status")),
    category: opt(first.get("category")),
    images: first
      .get("images")
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean),
    content,
    options,
    variants: rows.map((row) => {
      const stock = row.get("stock")
      return {
        external_id: row.get("external_variant_id"),
        sku: row.get("sku"),
        title: {
          "de-DE": row.get("variant_title_de"),
          "nl-NL": row.get("variant_title_nl"),
        },
        options: Object.fromEntries(
          options.map((o, i) => [
            o.title["de-DE"],
            row.get(`option${i + 1}_value_de`),
          ])
        ),
        prices: [{ currency: row.get("currency"), amount: row.get("price") }],
        stock: /^\d+$/.test(stock) ? Number(stock) : stock,
      }
    }),
  }
  return { raw, errors }
}
