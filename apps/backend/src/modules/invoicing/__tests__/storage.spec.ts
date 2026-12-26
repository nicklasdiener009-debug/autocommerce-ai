import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import {
  buildCreditNoteDocument,
  buildInvoiceDocument,
  remainingGroups,
  InvoiceError,
  type OrderFacts,
} from "../../../lib/invoicing/document"
import { sellerFromEnv } from "../../../lib/invoicing/seller"
import { Migration20261212141500 } from "../migrations/Migration20261212141500"
import AcInvoice from "../models/ac-invoice"
import AcInvoiceCounter from "../models/ac-invoice-counter"
import type InvoicingModuleService from "../service"

jest.setTimeout(120000)

const SELLER = sellerFromEnv({
  LEGAL_SELLER_NAME: "Example B.V.",
} as NodeJS.ProcessEnv)
const STORE = "sc_a"

const facts = (gross = 12_100): OrderFacts => ({
  display_id: 1,
  created_at: "2026-12-10T10:00:00.000Z",
  currency_code: "eur",
  locale: "nl-NL",
  buyer: { name: "Koper", address_lines: [], country_code: "nl" },
  total_minor: gross,
  items: [
    {
      title: "Mok",
      variant_title: null,
      quantity: 1,
      unit_gross_minor: gross,
      gross_minor: gross,
      rate_bp: 2100,
    },
  ],
  shipping: [],
})

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code?: string; message: string }
  }
  throw new Error("did not throw")
}

moduleIntegrationTestRunner<InvoicingModuleService>({
  moduleName: "invoicing",
  resolve: "./src/modules/invoicing",
  moduleModels: [AcInvoice, AcInvoiceCounter],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)
    let n = 0
    const orderId = () => `order_${++n}`
    const issue = (order_id = orderId(), over: Record<string, unknown> = {}) =>
      service.issueInvoice({
        store_id: STORE,
        order_id,
        seller_key: SELLER.key,
        document: buildInvoiceDocument(facts(), SELLER),
        ...over,
      })

    beforeEach(async () => {
      const m = new Migration20261212141500({} as never, {} as never)
      await m.up()
      for (const q of (m.getQueries() as unknown as string[]).filter((q) =>
        /trigger|function|number_positive/i.test(q)
      ))
        await sql(q)
    })

    it("numbers invoices 1, 2, 3 and formats the number", async () => {
      const a = await issue()
      const b = await issue()
      expect([a.invoice.number, b.invoice.number]).toEqual([1, 2])
      expect(a.invoice.number_text).toBe("INV-000001")
      expect(a.invoice.document.gross_minor).toBe(12_100)
      expect(a.invoice.gross_minor).toBe(12_100)
    })

    it("issues one invoice per order: a repeat returns the first", async () => {
      const o = orderId()
      const a = await issue(o)
      const b = await issue(o)
      expect(a.created).toBe(true)
      expect(b.created).toBe(false)
      expect(b.invoice.id).toBe(a.invoice.id)
      expect((await issue()).invoice.number).toBe(2)
    })

    it("numbering stays gap-free and unique under concurrency (30 orders at once)", async () => {
      const orders = Array.from({ length: 30 }, () => orderId())
      const results = await Promise.all(orders.map((o) => issue(o)))
      const numbers = results.map((r) => r.invoice.number).sort((x, y) => x - y)
      expect(numbers).toEqual(Array.from({ length: 30 }, (_, i) => i + 1))
      const [c] = await sql(
        `select "last_number" from "ac_invoice_counter" where "series" = 'invoice'`
      )
      expect(Number(c.last_number)).toBe(30)
    })

    it("the same order issued 10 times at once makes one invoice and no gap", async () => {
      const o = orderId()
      const results = await Promise.all(
        Array.from({ length: 10 }, () => issue(o))
      )
      expect(new Set(results.map((r) => r.invoice.id)).size).toBe(1)
      expect(results.filter((r) => r.created)).toHaveLength(1)
      expect((await issue()).invoice.number).toBe(2)
    })

    it("each seller has its own sequence", async () => {
      const a = await issue(orderId(), { seller_key: "seller_a" })
      const b = await issue(orderId(), { seller_key: "seller_b" })
      expect(a.invoice.number).toBe(1)
      expect(b.invoice.number).toBe(1)
    })

    it("a failed issue rolls the counter back (no number is burnt)", async () => {
      const bad = issue(orderId(), {
        document: {
          ...buildInvoiceDocument(facts(), SELLER),
          gross_minor: 2 ** 40,
        },
      })
      await expect(bad).rejects.toThrow()
      expect((await issue()).invoice.number).toBe(1)
    })

    describe("credit notes", () => {
      async function withInvoice(gross = 12_100) {
        const o = orderId()
        const { invoice } = await service.issueInvoice({
          store_id: STORE,
          order_id: o,
          seller_key: SELLER.key,
          document: buildInvoiceDocument(facts(gross), SELLER),
        })
        return { o, invoice }
      }
      const credit = (
        o: string,
        invoice: Awaited<ReturnType<typeof withInvoice>>["invoice"],
        refund: string,
        amount: number,
        over: Record<string, unknown> = {}
      ) =>
        service.issueCreditNote({
          store_id: STORE,
          order_id: o,
          seller_key: SELLER.key,
          original_invoice_id: invoice.id,
          refund_request_id: refund,
          build: ({ original, prior }) =>
            buildCreditNoteDocument(
              original.document,
              {
                number_text: original.number_text,
                issued_at: original.issued_at,
              },
              amount,
              remainingGroups(
                original.document,
                prior.map((p) => p.document)
              )
            ),
          ...over,
        })

      it("has its own series, references the invoice and is idempotent per refund", async () => {
        const { o, invoice } = await withInvoice()
        const a = await credit(o, invoice, "pprfd_1", 5_000)
        expect(a.invoice.number_text).toBe("CN-000001")
        expect(a.invoice.original_invoice_id).toBe(invoice.id)
        expect(a.invoice.gross_minor).toBe(-5_000)
        expect(a.invoice.document.original?.number_text).toBe(
          invoice.number_text
        )
        const again = await credit(o, invoice, "pprfd_1", 5_000)
        expect(again.created).toBe(false)
        expect(again.invoice.id).toBe(a.invoice.id)
        const b = await credit(o, invoice, "pprfd_2", 7_100)
        expect(b.invoice.number_text).toBe("CN-000002")
      })

      it("refuses credit above the invoice, a missing or foreign invoice and bad input", async () => {
        const { o, invoice } = await withInvoice()
        await credit(o, invoice, "pprfd_1", 12_000)
        const over = await failure(credit(o, invoice, "pprfd_2", 101))
        expect(over).toBeInstanceOf(InvoiceError)
        expect(over.code).toBe("credit_exceeds_invoice")
        const other = await withInvoice()
        expect(
          (await failure(credit(o, other.invoice, "pprfd_3", 100))).code
        ).toBe("not_found")
        expect(
          (
            await failure(
              credit(o, invoice, "pprfd_4", 100, { store_id: "sc_b" })
            )
          ).code
        ).toBe("not_found")
        expect(
          (
            await failure(
              service.issueCreditNote({
                store_id: STORE,
                order_id: o,
                seller_key: SELLER.key,
                build: () => invoice.document,
              })
            )
          ).code
        ).toBe("invalid_credit_note")
      })

      it("a credit note stays in the invoice's seller sequence (B140-01)", async () => {
        const { o, invoice } = await withInvoice()
        const e = await failure(
          credit(o, invoice, "pprfd_s1", 100, { seller_key: "other_seller" })
        )
        expect(e.code).toBe("invalid_credit_note")
        expect((await credit(o, invoice, "pprfd_s2", 100)).invoice.number).toBe(
          1
        )
      })

      it("a crash while building the credit note burns no number (B140-01)", async () => {
        const { o, invoice } = await withInvoice()
        await expect(
          credit(o, invoice, "pprfd_x1", 100, {
            build: () => {
              throw new Error("crash mid-issue")
            },
          })
        ).rejects.toThrow(/crash mid-issue/)
        expect(
          (await credit(o, invoice, "pprfd_x1", 100)).invoice.number_text
        ).toBe("CN-000001")
      })

      it("one refund retried 10 times at once makes one credit note; stores share the seller sequence (B140-01)", async () => {
        const { o, invoice } = await withInvoice()
        const results = await Promise.all(
          Array.from({ length: 10 }, () => credit(o, invoice, "pprfd_r1", 500))
        )
        expect(results.filter((r) => r.created)).toHaveLength(1)
        expect(new Set(results.map((r) => r.invoice.id)).size).toBe(1)
        const b = await issue(orderId(), { store_id: "sc_b" })
        const c = await issue(orderId(), { store_id: "sc_c" })
        expect(c.invoice.number).toBe(b.invoice.number + 1)
      })

      it("invoices and credit notes issued together keep both series gap-free (B140-01)", async () => {
        const base = await Promise.all(
          Array.from({ length: 6 }, () => withInvoice(10_000))
        )
        await Promise.all([
          ...base.map((b, i) => credit(b.o, b.invoice, `pprfd_m${i}`, 1_000)),
          ...Array.from({ length: 6 }, () => issue()),
        ])
        for (const series of ["invoice", "credit_note"]) {
          const rows = await sql(
            `select "number" from "ac_invoice" where "series" = ? order by "number"`,
            [series]
          )
          expect(rows.map((r) => Number(r.number))).toEqual(
            rows.map((_, i) => i + 1)
          )
        }
      })

      it("credit notes issued concurrently never exceed the invoice or skip a number", async () => {
        const { o, invoice } = await withInvoice(10_000)
        const results = await Promise.allSettled(
          Array.from({ length: 8 }, (_, i) =>
            credit(o, invoice, `pprfd_c${i}`, 3_000)
          )
        )
        const ok = results.filter((r) => r.status === "fulfilled")
        expect(ok).toHaveLength(3)
        const rows = await sql(
          `select "number" from "ac_invoice" where "series" = 'credit_note' order by "number"`
        )
        expect(rows.map((r) => Number(r.number))).toEqual([1, 2, 3])
      })
    })

    describe("reads", () => {
      it("lists an order's documents and scopes by store", async () => {
        const o = orderId()
        const { invoice } = await issue(o)
        expect((await service.listForOrder(STORE, o)).map((r) => r.id)).toEqual(
          [invoice.id]
        )
        expect(await service.listForOrder("sc_b", o)).toEqual([])
        expect((await service.getDocument(invoice.id, STORE))?.id).toBe(
          invoice.id
        )
        expect(await service.getDocument(invoice.id, "sc_b")).toBeNull()
        expect((await service.getDocument(invoice.id, null))?.id).toBe(
          invoice.id
        )
      })
    })

    describe("database guarantees", () => {
      it("invoices are append-only", async () => {
        const { invoice } = await issue()
        await expect(
          sql(`update "ac_invoice" set "gross_minor" = 1 where "id" = ?`, [
            invoice.id,
          ])
        ).rejects.toThrow(/append_only/)
        await expect(
          sql(`delete from "ac_invoice" where "id" = ?`, [invoice.id])
        ).rejects.toThrow(/append_only/)
        await expect(sql(`truncate "ac_invoice"`)).rejects.toThrow(
          /append_only/
        )
      })

      it("an invoice cannot be inserted with a number other than the counter's", async () => {
        await issue()
        const ins = (num: number) =>
          sql(
            `insert into "ac_invoice" ("id","store_id","order_id","seller_key","series","number","number_text","currency","locale","gross_minor","issued_at","document") values (?, 's','o_x',?, 'invoice', ?, 'X','EUR','nl-NL',1, now(), '{}'::jsonb)`,
            [`acinv_raw${num}`, SELLER.key, num]
          )
        await expect(ins(5)).rejects.toThrow(/number_check/)
        await expect(ins(1)).rejects.toThrow()
      })

      it("the counter cannot skip, be deleted, or move without an invoice", async () => {
        await issue()
        await expect(
          sql(`update "ac_invoice_counter" set "last_number" = 9`)
        ).rejects.toThrow(/counter_guard/)
        await expect(sql(`delete from "ac_invoice_counter"`)).rejects.toThrow(
          /counter_guard/
        )
        await expect(sql(`truncate "ac_invoice_counter"`)).rejects.toThrow(
          /counter_guard/
        )
        // +1 without an invoice: refused when the transaction commits.
        await expect(
          sql(
            `update "ac_invoice_counter" set "last_number" = "last_number" + 1`
          )
        ).rejects.toThrow(/has_invoice/)
      })
    })
  },
})
