import { listQuery as orderOps } from "../../order-ops/shared"
import { listQuery as exceptions } from "../../exceptions/shared"
import { casesQuery as support } from "../../support/shared"
import { entriesQuery as ledger } from "../shared"

/** B148-06: every admin list endpoint caps page size and offset. */
const cases: [string, { parse: (v: unknown) => any; safeParse: (v: unknown) => { success: boolean } }, object, number][] = [
  ["order-ops", orderOps, { store_id: "store_a" }, 100],
  ["exceptions", exceptions, { store_id: "store_a" }, 200],
  ["support cases", support, {}, 100],
  ["finance entries", ledger, { store_id: "store_a" }, 200],
]

describe.each(cases)("%s list caps", (_n, schema, base, max) => {
  const ok = (extra: object) => schema.safeParse({ ...base, ...extra }).success
  it("defaults to 50 rows from offset 0", () => {
    const q = schema.parse(base)
    expect(q.limit).toBe(50)
    expect(q.offset).toBe(0)
  })
  it(`accepts up to ${max} and refuses more`, () => {
    expect(ok({ limit: String(max) })).toBe(true)
    expect(ok({ limit: String(max + 1) })).toBe(false)
    expect(ok({ limit: "0" })).toBe(false)
    expect(ok({ limit: "-1" })).toBe(false)
    expect(ok({ limit: "1.5" })).toBe(false)
    expect(ok({ limit: "abc" })).toBe(false)
  })
  it("caps offset at 1,000,000 and refuses negatives", () => {
    expect(ok({ offset: "1000000" })).toBe(true)
    expect(ok({ offset: "1000001" })).toBe(false)
    expect(ok({ offset: "-1" })).toBe(false)
  })
  it("refuses unknown query keys", () => {
    expect(ok({ page_size: "5000" })).toBe(false)
  })
})
