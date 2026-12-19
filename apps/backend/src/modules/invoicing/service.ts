import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import {
  InvoiceError,
  type InvoiceDocument,
} from "../../lib/invoicing/document"
import AcInvoice from "./models/ac-invoice"
import AcInvoiceCounter from "./models/ac-invoice-counter"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

export type InvoiceRow = {
  id: string
  store_id: string
  order_id: string
  seller_key: string
  series: "invoice" | "credit_note"
  number: number
  number_text: string
  original_invoice_id: string | null
  refund_request_id: string | null
  currency: string
  locale: string
  gross_minor: number
  issued_at: string
  document: InvoiceDocument
}

const PREFIX = { invoice: "INV", credit_note: "CN" } as const

export function numberText(
  series: "invoice" | "credit_note",
  n: number
): string {
  return `${PREFIX[series]}-${String(n).padStart(6, "0")}`
}

const toRow = (r: any): InvoiceRow => ({
  id: r.id,
  store_id: r.store_id,
  order_id: r.order_id,
  seller_key: r.seller_key,
  series: r.series,
  number: Number(r.number),
  number_text: r.number_text,
  original_invoice_id: r.original_invoice_id,
  refund_request_id: r.refund_request_id,
  currency: r.currency,
  locale: r.locale,
  gross_minor: Number(r.gross_minor),
  issued_at: new Date(r.issued_at).toISOString(),
  document: r.document,
})

export type IssueInput = {
  store_id: string
  order_id: string
  seller_key: string
  document?: InvoiceDocument
  /**
   * Credit notes: builds the document inside the order lock, from the
   * original invoice and the credit notes already issued against it.
   */
  build?: (ctx: {
    original: InvoiceRow
    prior: InvoiceRow[]
  }) => InvoiceDocument
  /** Credit notes only. */
  original_invoice_id?: string
  refund_request_id?: string
  issued_at?: Date
}

/**
 * Invoices and credit notes (AG-009-10). Writes are raw SQL inside one
 * transaction per document, under a per-order advisory lock: the counter
 * increment and the insert commit together or not at all, so numbers have no
 * gaps; the database triggers of the migration enforce the same rules.
 */
class InvoicingModuleService extends MedusaService({
  AcInvoice,
  AcInvoiceCounter,
}) {
  /** Issues the invoice of an order once; a repeat returns the first one. */
  @InjectManager()
  async issueInvoice(
    input: IssueInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ invoice: InvoiceRow; created: boolean }> {
    return this.issue_(input, "invoice", sharedContext)
  }

  /**
   * Issues a credit note for a refund once. The original invoice must exist
   * in the same store and the credit notes of an invoice never add up to
   * more than the invoice.
   */
  @InjectManager()
  async issueCreditNote(
    input: IssueInput,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ invoice: InvoiceRow; created: boolean }> {
    if (
      !input.original_invoice_id ||
      !input.refund_request_id ||
      !input.build
    ) {
      throw new InvoiceError(
        "invalid_credit_note",
        400,
        "a credit note needs the original invoice and the refund"
      )
    }
    return this.issue_(input, "credit_note", sharedContext)
  }

  @InjectTransactionManager()
  protected async issue_(
    input: IssueInput,
    series: "invoice" | "credit_note",
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ invoice: InvoiceRow; created: boolean }> {
    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `invoicing:order:${input.order_id}`,
    ])
    const existing =
      series === "invoice"
        ? await sql.execute(
            `select * from "ac_invoice" where "order_id" = ? and "series" = 'invoice' and "deleted_at" is null`,
            [input.order_id]
          )
        : await sql.execute(
            `select * from "ac_invoice" where "refund_request_id" = ? and "deleted_at" is null`,
            [input.refund_request_id]
          )
    if (existing[0]) {
      const row = toRow(existing[0])
      if (row.store_id !== input.store_id) throw notFound()
      return { invoice: row, created: false }
    }
    let doc = input.document as InvoiceDocument
    if (series === "credit_note") {
      const orig = await sql.execute(
        `select * from "ac_invoice" where "id" = ? and "store_id" = ? and "order_id" = ? and "series" = 'invoice' and "deleted_at" is null`,
        [input.original_invoice_id, input.store_id, input.order_id]
      )
      if (!orig[0]) throw notFound()
      // A credit note continues the sequence of the seller that issued the
      // invoice; another key would split one legal entity's numbers.
      if (orig[0].seller_key !== input.seller_key) {
        throw new InvoiceError(
          "invalid_credit_note",
          400,
          "the credit note seller differs from the invoice seller"
        )
      }
      const prior = await sql.execute(
        `select * from "ac_invoice" where "original_invoice_id" = ? and "deleted_at" is null order by "number"`,
        [input.original_invoice_id]
      )
      if (!input.build) {
        throw new InvoiceError("invalid_credit_note", 400, "no builder")
      }
      doc = input.build({ original: toRow(orig[0]), prior: prior.map(toRow) })
      const credited = prior.reduce((s, r) => s - Number(r.gross_minor), 0)
      if (credited - doc.gross_minor > Number(orig[0].gross_minor)) {
        throw new InvoiceError(
          "credit_exceeds_invoice",
          409,
          "credit notes would exceed the invoice total"
        )
      }
    }
    // Row lock on the counter serialises concurrent issuers of one seller.
    const counter = await sql.execute(
      `insert into "ac_invoice_counter" ("id", "seller_key", "series", "last_number")
       values (?, ?, ?, 1)
       on conflict ("seller_key", "series") where "deleted_at" is null
       do update set "last_number" = "ac_invoice_counter"."last_number" + 1, "updated_at" = now()
       returning "last_number"`,
      [generateEntityId(undefined, "acinvc"), input.seller_key, series]
    )
    const n = Number(counter[0].last_number)
    const rows = await sql.execute(
      `insert into "ac_invoice" ("id", "store_id", "order_id", "seller_key", "series", "number", "number_text", "original_invoice_id", "refund_request_id", "currency", "locale", "gross_minor", "issued_at", "document")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb) returning *`,
      [
        generateEntityId(undefined, "acinv"),
        input.store_id,
        input.order_id,
        input.seller_key,
        series,
        n,
        numberText(series, n),
        input.original_invoice_id ?? null,
        input.refund_request_id ?? null,
        doc.currency,
        doc.locale,
        doc.gross_minor,
        (input.issued_at ?? new Date()).toISOString(),
        JSON.stringify(doc),
      ]
    )
    return { invoice: toRow(rows[0]), created: true }
  }

  /** Documents of one order in a store, invoice first, then credit notes by number. */
  @InjectManager()
  async listForOrder(
    store_id: string,
    order_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<InvoiceRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "ac_invoice" where "store_id" = ? and "order_id" = ? and "deleted_at" is null order by "series" asc, "number" asc`,
      [store_id, order_id]
    )
    return rows.map(toRow)
  }

  /** Documents of a store issued in [from, to), read-only (accountant export). */
  @InjectManager()
  async listForPeriod(
    store_id: string,
    from: Date,
    to: Date,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<InvoiceRow[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "ac_invoice" where "store_id" = ? and "issued_at" >= ? and "issued_at" < ? and "deleted_at" is null order by "series" asc, "number" asc`,
      [store_id, from.toISOString(), to.toISOString()]
    )
    return rows.map(toRow)
  }

  /** One document by id; with a store it is scoped to that store (404 otherwise). */
  @InjectManager()
  async getDocument(
    id: string,
    store_id: string | null,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<InvoiceRow | null> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "ac_invoice" where "id" = ? and "deleted_at" is null${store_id ? ` and "store_id" = ?` : ""}`,
      store_id ? [id, store_id] : [id]
    )
    return rows[0] ? toRow(rows[0]) : null
  }
}

function notFound() {
  return new InvoiceError("not_found", 404, "not found")
}

export default InvoicingModuleService
