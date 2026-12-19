import {
  ANONYMISED_ADDRESS,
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
  shipping_address_id?: string | null
  billing_address_id?: string | null
}

type Address = Record<string, unknown> & { id: string }

/** In-memory stand-in for the Order module honouring the filter used. */
const fake = (rows: Row[], addresses: Address[] = []) => {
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
  const store: OrderEmailStore & {
    updates: number
    addressUpdates: number
    failAddresses: boolean
  } = {
    updates: 0,
    addressUpdates: 0,
    failAddresses: false,
    listAndCountOrders: async (f, c: any) => {
      const all = due(f)
      return [
        all.slice(0, c.take).map((r) => ({
          id: r.id,
          shipping_address_id: r.shipping_address_id,
          billing_address_id: r.billing_address_id,
        })),
        all.length,
      ]
    },
    updateOrderAddresses: async (data) => {
      store.addressUpdates++
      if (store.failAddresses) throw new Error("address write failed")
      for (const d of data)
        Object.assign(addresses.find((a) => a.id === d.id)!, d)
      return []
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

  describe("addresses (B161-10)", () => {
    const addr = (id: string): Address => ({
      id,
      first_name: "Ann",
      last_name: "Example",
      company: "Ex BV",
      address_1: "Main 1",
      address_2: "B",
      city: "Utrecht",
      province: "UT",
      postal_code: "3511 AA",
      phone: "+31 30 000",
      country_code: "nl",
      customer_id: "cus_1",
      metadata: { door: "1234" },
    })
    const world = () => {
      const data = rows()
      data[0].shipping_address_id = "a1s"
      data[0].billing_address_id = "a1b"
      data[2].shipping_address_id = "a3s" // inside the period
      data[3].billing_address_id = "a4b" // changed later: inside
      const addresses = ["a1s", "a1b", "a3s", "a4b"].map(addr)
      return { data, addresses, s: fake(data, addresses) }
    }

    it("clears every personal field of both addresses of a due order; country stays", async () => {
      const { addresses, s } = world()
      await anonymiseExpiredOrderEmails(s, before)
      for (const a of addresses.slice(0, 2)) {
        for (const k of Object.keys(ANONYMISED_ADDRESS)) expect(a[k]).toBeNull()
        expect(a.country_code).toBe("nl")
        expect(a.customer_id).toBe("cus_1")
      }
    })

    it("never touches the addresses of orders inside the period", async () => {
      const { addresses, s } = world()
      await anonymiseExpiredOrderEmails(s, before)
      expect(addresses[2]).toEqual(addr("a3s"))
      expect(addresses[3]).toEqual(addr("a4b"))
    })

    it("lists exactly the personal fields, never country or ids", () => {
      expect(Object.keys(ANONYMISED_ADDRESS).sort()).toEqual(
        [
          "address_1",
          "address_2",
          "city",
          "company",
          "first_name",
          "last_name",
          "metadata",
          "phone",
          "postal_code",
          "province",
        ].sort()
      )
    })

    it("a failed address write leaves the e-mail, so the next run retries; then idempotent", async () => {
      const { data, addresses, s } = world()
      s.failAddresses = true
      await expect(anonymiseExpiredOrderEmails(s, before)).rejects.toThrow()
      expect(data[0].email).toBe("a@x.test")
      s.failAddresses = false
      expect(await anonymiseExpiredOrderEmails(s, before)).toEqual({
        anonymised: 2,
      })
      expect(addresses[0].first_name).toBeNull()
      s.addressUpdates = 0
      s.updates = 0
      expect(await anonymiseExpiredOrderEmails(s, before)).toEqual({
        anonymised: 0,
      })
      expect([s.addressUpdates, s.updates]).toEqual([0, 0])
    })

    it("dry writes no address", async () => {
      const { addresses, s } = world()
      await anonymiseExpiredOrderEmails(s, before, { dry: true })
      expect(s.addressUpdates).toBe(0)
      expect(addresses[0]).toEqual(addr("a1s"))
    })
  })
})
