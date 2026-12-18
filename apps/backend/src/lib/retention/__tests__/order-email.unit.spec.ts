import {
  ANONYMISED_ORDER_EMAIL,
  anonymiseExpiredOrderEmails,
  type OrderEmailStore,
} from "../order-email"
import { fiscalCutoff } from "../policy"

type Row = {
  id: string
  email: string | null
  created_at: Date
  updated_at: Date
}

/** In-memory stand-in for the Order module honouring the filter used. */
const fake = (rows: Row[]) => {
  const due = (f: any) =>
    rows
      .filter(
        (r) =>
          r.created_at < f.created_at.$lt &&
          r.updated_at < f.updated_at.$lt &&
          r.email !== null &&
          r.email !== f.email.$ne
      )
      .sort((a, b) => a.id.localeCompare(b.id))
  const store: OrderEmailStore & { updates: number } = {
    updates: 0,
    listAndCountOrders: async (f, c: any) => {
      const all = due(f)
      return [all.slice(0, c.take).map((r) => ({ id: r.id })), all.length]
    },
    updateOrders: async (data) => {
      store.updates++
      for (const d of data) {
        const r = rows.find((x) => x.id === d.id)!
        r.email = d.email
        r.updated_at = new Date()
      }
      return []
    },
  }
  return store
}

const d = (s: string) => new Date(s)
const now = d("2034-03-01T02:50:00Z")
const before = fiscalCutoff(now, 7)

describe("anonymiseExpiredOrderEmails (B124-07 G5)", () => {
  const rows = (): Row[] => [
    {
      id: "o1",
      email: "a@x.test",
      created_at: d("2025-05-01"),
      updated_at: d("2025-06-01"),
    },
    {
      id: "o2",
      email: "b@x.test",
      created_at: d("2026-12-31T23:00:00Z"),
      updated_at: d("2026-12-31T23:30:00Z"),
    },
    // Ordered in 2027: kept until 2035.
    {
      id: "o3",
      email: "c@x.test",
      created_at: d("2027-01-01T00:00:00Z"),
      updated_at: d("2027-01-02"),
    },
    // Old order changed later (e.g. refund in 2028): kept.
    {
      id: "o4",
      email: "d@x.test",
      created_at: d("2026-01-01"),
      updated_at: d("2028-02-01"),
    },
    {
      id: "o5",
      email: null,
      created_at: d("2020-01-01"),
      updated_at: d("2020-01-01"),
    },
  ]

  it("cutoff is 1 January of the year seven years back", () => {
    expect(before.toISOString()).toBe("2027-01-01T00:00:00.000Z")
    expect(fiscalCutoff(d("2034-12-31T23:59:59Z"), 7).toISOString()).toBe(
      "2027-01-01T00:00:00.000Z"
    )
  })

  it("anonymises only orders created and last changed before the cutoff, in batches", async () => {
    const data = rows()
    const s = fake(data)
    expect(await anonymiseExpiredOrderEmails(s, before, { batch: 1 })).toEqual({
      anonymised: 2,
    })
    expect(data.map((r) => r.email)).toEqual([
      ANONYMISED_ORDER_EMAIL,
      ANONYMISED_ORDER_EMAIL,
      "c@x.test",
      "d@x.test",
      null,
    ])
    expect(s.updates).toBe(2)
  })

  it("is idempotent: a second run changes nothing", async () => {
    const data = rows()
    const s = fake(data)
    await anonymiseExpiredOrderEmails(s, before)
    const snapshot = JSON.stringify(data)
    s.updates = 0
    expect(await anonymiseExpiredOrderEmails(s, before)).toEqual({
      anonymised: 0,
    })
    expect(s.updates).toBe(0)
    expect(JSON.stringify(data)).toBe(snapshot)
  })

  it("two overlapping runs write the same fixed value (double-run safe)", async () => {
    const data = rows()
    const s = fake(data)
    const [a, b] = await Promise.all([
      anonymiseExpiredOrderEmails(s, before),
      anonymiseExpiredOrderEmails(s, before),
    ])
    expect(a.anonymised + b.anonymised).toBeGreaterThanOrEqual(2)
    expect(data.filter((r) => r.email === ANONYMISED_ORDER_EMAIL)).toHaveLength(
      2
    )
    expect(data[2].email).toBe("c@x.test")
  })

  it("dry counts and writes nothing", async () => {
    const data = rows()
    const s = fake(data)
    expect(await anonymiseExpiredOrderEmails(s, before, { dry: true })).toEqual(
      {
        anonymised: 2,
      }
    )
    expect(s.updates).toBe(0)
  })

  it("never anonymises before the period ends (ordered this year)", async () => {
    const data = rows()
    const s = fake(data)
    await anonymiseExpiredOrderEmails(
      s,
      fiscalCutoff(d("2033-12-31T23:00:00Z"), 7)
    )
    // cutoff 2026-01-01: only o1 (2025) is due.
    expect(
      data.filter((r) => r.email === ANONYMISED_ORDER_EMAIL).map((r) => r.id)
    ).toEqual(["o1"])
  })
})
