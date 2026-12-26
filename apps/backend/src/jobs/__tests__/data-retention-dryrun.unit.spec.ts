import { runRetention } from "../data-retention"
import { ANONYMISED_ORDER_EMAIL } from "../../lib/retention/order-email"
import { DAY_MS } from "../../lib/retention/policy"

/**
 * B182-06: dry-run of the retention job over seeded synthetic data (in-memory
 * stores that apply the same cutoffs the real filters do). Asserts that dry
 * changes nothing, that "on" anonymises only what is due, and that nothing
 * fiscal (orders, totals) is ever deleted or shortened early.
 */
const NOW = new Date("2026-12-19T02:50:00Z")
const ago = (days: number) => new Date(NOW.getTime() - days * DAY_MS)

type Order = {
  id: string
  market: "nl" | "de"
  email: string
  total: number
  created_at: Date
  updated_at: Date
}
const seedOrders = (): Order[] =>
  [
    ["o_nl_2015", "nl", "2015-06-01"],
    ["o_de_2015_end", "de", "2015-12-31T23:59:59Z"],
    ["o_nl_2016_start", "nl", "2016-01-01"], // exactly at cutoff: NOT due
    ["o_de_2018", "de", "2018-05-05"],
    ["o_nl_2026", "nl", "2026-12-01"],
    ["o_de_2021_anon", "de", "2015-01-01"], // already anonymised
  ].map(([id, market, d], i) => ({
    id,
    market: market as "nl" | "de",
    email: id.endsWith("anon")
      ? ANONYMISED_ORDER_EMAIL
      : `buyer${i}@example.test`,
    total: 1000 + i,
    created_at: new Date(d),
    updated_at: new Date(d),
  }))

function build() {
  const orders = seedOrders()
  const contacts = [
    { id: "c_old", at: ago(400), email: "a@example.test" },
    { id: "c_new", at: ago(10), email: "b@example.test" },
  ]
  const messages = [
    { id: "m_old", at: ago(800), open: false, text: "hello" },
    { id: "m_open", at: ago(800), open: true, text: "open case" },
    { id: "m_new", at: ago(30), open: false, text: "recent" },
  ]
  const counts = (dry: boolean) => ({ dry })
  const privacy = {
    purgeExpired: jest.fn(
      async (_n: Date, _p: unknown, o: { dry: boolean }) => {
        const due = contacts.filter((c) => c.email && c.at < ago(365))
        if (!o.dry) due.forEach((c) => (c.email = ""))
        return { contacts_erased: due.length, privacy_details_cleared: 0 }
      }
    ),
    openRequestCaseIds: jest.fn(async () => ["m_open"]),
    recordRetentionRun: jest.fn(async () => undefined),
  }
  const support = {
    redactExpiredInbound: jest.fn(
      async (before: Date, o: { dry: boolean; exclude_case_ids: string[] }) => {
        const due = messages.filter(
          (m) =>
            m.text !== "[redacted]" &&
            m.at < before &&
            !m.open &&
            !o.exclude_case_ids.includes(m.id)
        )
        if (!o.dry) due.forEach((m) => (m.text = "[redacted]"))
        return { cases: due.length, redacted: due.length }
      }
    ),
  }
  void counts
  const orderStore = {
    listAndCountOrders: jest.fn(
      async (
        f: any,
        c: { take?: number }
      ): Promise<[{ id: string }[], number]> => {
        const rows = orders.filter(
          (o) =>
            o.created_at < f.created_at.$lt &&
            o.updated_at < f.updated_at.$lt &&
            o.email !== f.email.$ne
        )
        return [rows.slice(0, c.take ?? rows.length), rows.length]
      }
    ),
    updateOrders: jest.fn(async (d: { id: string; email: string }[]) => {
      for (const u of d) {
        const o = orders.find((x) => x.id === u.id)!
        o.email = u.email // email only; totals untouched
      }
    }),
  }
  const logger = { info: jest.fn(), warn: jest.fn() }
  const container = {
    resolve: (k: string) =>
      k === "logger"
        ? logger
        : k === "privacy_request"
          ? privacy
          : k === "order"
            ? orderStore
            : support,
  } as never
  return { orders, contacts, messages, container, privacy }
}

describe("data retention dry-run (B182-06)", () => {
  it("dry reports what is due per step and changes nothing", async () => {
    const s = build()
    const before = JSON.stringify([s.orders, s.contacts, s.messages])
    const r = await runRetention(s.container, NOW, { DATA_RETENTION: "dry" })
    expect(r).toMatchObject({
      mode: "dry",
      contacts_erased: 1,
      support_messages_redacted: 1, // m_old only; m_open excluded, m_new too young
      order_emails_anonymised: 2, // 2015 NL + 2015 DE; 2016-01-01 is not due
    })
    expect(JSON.stringify([s.orders, s.contacts, s.messages])).toBe(before)
    expect(s.privacy.recordRetentionRun).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "dry", failed_steps: 0 })
    )
  })

  it("on matches the dry counts, anonymises PII on schedule and deletes nothing fiscal", async () => {
    const s = build()
    const dry = await runRetention(s.container, NOW, { DATA_RETENTION: "dry" })
    const totals = s.orders.map((o) => [o.id, o.total, o.market])
    const on = await runRetention(s.container, NOW, { DATA_RETENTION: "on" })
    expect(on).toMatchObject({
      contacts_erased: dry!.contacts_erased,
      support_messages_redacted: dry!.support_messages_redacted,
      order_emails_anonymised: dry!.order_emails_anonymised,
    })
    const mail = (id: string) => s.orders.find((o) => o.id === id)!.email
    expect(mail("o_nl_2015")).toBe(ANONYMISED_ORDER_EMAIL)
    expect(mail("o_de_2015_end")).toBe(ANONYMISED_ORDER_EMAIL)
    // not due: kept for the 10-year fiscal period, either market
    for (const id of ["o_nl_2016_start", "o_de_2018", "o_nl_2026"])
      expect(mail(id)).not.toBe(ANONYMISED_ORDER_EMAIL)
    // no order removed, totals and markets untouched
    expect(s.orders.map((o) => [o.id, o.total, o.market])).toEqual(totals)
    expect(s.messages.find((m) => m.id === "m_open")!.text).toBe("open case")
    expect(s.messages.find((m) => m.id === "m_old")!.text).toBe("[redacted]")
    // idempotent: second run finds nothing due
    const again = await runRetention(s.container, NOW, { DATA_RETENTION: "on" })
    expect(again).toMatchObject({
      contacts_erased: 0,
      support_messages_redacted: 0,
      order_emails_anonymised: 0,
    })
  })

  it("a shorter RETENTION_ORDER_EMAIL_YEARS cannot anonymise fiscal data early", async () => {
    const s = build()
    const r = await runRetention(s.container, NOW, {
      DATA_RETENTION: "on",
      RETENTION_ORDER_EMAIL_YEARS: "2",
    })
    expect(r!.order_emails_anonymised).toBe(2)
    expect(s.orders.find((o) => o.id === "o_de_2018")!.email).not.toBe(
      ANONYMISED_ORDER_EMAIL
    )
  })
})
