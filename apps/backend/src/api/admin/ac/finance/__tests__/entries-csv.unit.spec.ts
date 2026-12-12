/**
 * Finance CSV export route and its request schemas: strict query, safe
 * headers, coded errors mapped, adjustments/corrections strict and safe-int.
 */
import { GET } from "../entries.csv/route"
import { adminKey, entryBody, reconciliationBody, sendError } from "../shared"
import { FinanceError } from "../../../../../lib/finance/errors"

function mkRes() {
  const res: any = { statusCode: 200, body: undefined, headers: {} }
  res.status = (s: number) => ((res.statusCode = s), res)
  res.json = (b: unknown) => ((res.body = b), res)
  res.send = (b: unknown) => ((res.body = b), res)
  res.setHeader = (k: string, v: string) => (res.headers[k] = v)
  return res
}
const reqWith = (query: any, exportEntries: jest.Mock) =>
  ({ query, scope: { resolve: () => ({ exportEntries }) } }) as any

describe("GET finance/entries.csv", () => {
  it("rejects unknown query keys and bad dates with 400 before touching the ledger", async () => {
    const fn = jest.fn()
    for (const q of [
      { store_id: "s1", extra: "1" },
      { store_id: "s1", from: "yesterday" },
      {},
    ]) {
      const res = mkRes()
      await GET(reqWith(q, fn), res)
      expect(res.statusCode).toBe(400)
    }
    expect(fn).not.toHaveBeenCalled()
  })

  it("sends a no-store attachment and neutralises formula cells", async () => {
    const fn = jest.fn(async () => [
      {
        id: "e1",
        store_id: "s1",
        kind: "adjustment",
        status: "confirmed",
        amount_minor: -1250,
        currency: "eur",
        source_ref: '=HYPERLINK("http://x")',
        occurred_at: new Date("2026-01-01T00:00:00Z"),
        recorded_at: new Date("2026-01-01T00:00:00Z"),
        recorded_by: "user_1",
        source: "admin",
      },
    ])
    const res = mkRes()
    await GET(reqWith({ store_id: "s1" }, fn as any), res)
    expect(fn).toHaveBeenCalledWith({ store_id: "s1" })
    expect(res.statusCode).toBe(200)
    expect(res.headers["Content-Type"]).toBe("text/csv; charset=utf-8")
    expect(res.headers["Cache-Control"]).toBe("no-store")
    expect(res.headers["Content-Disposition"]).toContain("attachment")
    expect(typeof res.body).toBe("string")
    expect(res.body).not.toMatch(/(^|,|\n)"?=HYPERLINK/)
  })

  it("maps a coded ledger refusal (too many rows) to 400 and rethrows others", async () => {
    const res = mkRes()
    await GET(
      reqWith(
        { store_id: "s1" },
        jest.fn(async () => {
          throw new FinanceError("export_too_large", 400, "too many")
        }) as any
      ),
      res
    )
    expect(res.statusCode).toBe(400)
    expect(res.body.code).toBe("export_too_large")
    await expect(
      GET(
        reqWith(
          { store_id: "s1" },
          jest.fn(async () => {
            throw new Error("db")
          }) as any
        ),
        mkRes()
      )
    ).rejects.toThrow("db")
  })
})

describe("finance shared schemas", () => {
  const adj = {
    kind: "adjustment",
    store_id: "s1",
    amount_minor: 100,
    currency: "eur",
    status: "confirmed",
    source_ref: "ref-1",
    idempotency_key: "idem-1",
    occurred_at: "2026-01-01T00:00:00Z",
  }
  it("adminKey namespaces admin writes away from system keys", () => {
    expect(adminKey("s1", "k")).toBe("admin:s1:k")
  })
  it("entryBody rejects unsafe integers, floats, uppercase currency, unknown keys", () => {
    const ok = (p: object) => entryBody.safeParse({ ...adj, ...p }).success
    expect(entryBody.safeParse(adj).success).toBe(true)
    expect(ok({ amount_minor: 1.5 })).toBe(false)
    expect(ok({ amount_minor: Number.MAX_SAFE_INTEGER + 2 })).toBe(false)
    expect(ok({ currency: "EUR" })).toBe(false)
    expect(ok({ occurred_at: "not a date" })).toBe(false)
    expect(ok({ unexpected: true })).toBe(false)
    expect(ok({ kind: "refund" })).toBe(false)
  })
  it("reconciliationBody needs from < to and at most 100 orders", () => {
    const b = {
      store_id: "s1",
      from: "2026-01-02T00:00:00Z",
      to: "2026-01-01T00:00:00Z",
    }
    expect(reconciliationBody.safeParse(b).success).toBe(false)
    expect(
      reconciliationBody.safeParse({ ...b, from: b.to, to: b.from }).success
    ).toBe(true)
    expect(
      reconciliationBody.safeParse({
        ...b,
        from: b.to,
        to: b.from,
        order_ids: new Array(101).fill("o"),
      }).success
    ).toBe(false)
  })
  it("sendError maps coded errors and rethrows the rest", () => {
    const r = mkRes()
    sendError(r, new FinanceError("not_found", 404, "x"))
    expect(r.statusCode).toBe(404)
    expect(() => sendError(mkRes(), new Error("x"))).toThrow()
  })
})
