import {
  RECOVERY_GRACE_SECONDS,
  RECOVERY_PAGE,
  RECOVERY_WINDOW_SECONDS,
  recoverMissedMails,
  recoverySources,
  type RecoveryDeps,
  type RecoverySource,
} from "../recovery"
import { ORDER_CONFIRMATION } from "../templates"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../lib/checkout/constants"

/**
 * B140-05 G2 and B140-05b G4/G5: every customer mail row was written only
 * after its state committed (subscriber or emitCustomerEvent). A crash in
 * between, or a lost event, left no row and the mail was never sent.
 */
function fake(sources: RecoverySource[], existing: string[]) {
  const rows = new Set(existing)
  const ensured: string[] = []
  const warns: string[] = []
  const errors: string[] = []
  const deps: RecoveryDeps = {
    sources,
    existingSubjects: async (template, ids) =>
      new Set(ids.filter((i) => rows.has(`${template}|${i}`))),
    ensureDispatch: async (template, id) => {
      const k = `${template}|${id}`
      const created = !rows.has(k)
      rows.add(k)
      ensured.push(k)
      return { id: `d_${id}`, created }
    },
    logger: { warn: (m) => warns.push(m), error: (m) => errors.push(m) },
    now: () => Date.parse("2026-12-13T10:00:00Z"),
  }
  return { deps, ensured, warns, errors }
}
const src = (template: string, ids: string[]): RecoverySource => ({
  template,
  list: async () => ids,
})

describe("customer mail recovery", () => {
  it("writes the missing row per source and template", async () => {
    const f = fake(
      [
        src(ORDER_CONFIRMATION, ["order_1", "order_2"]),
        src("order-shipped", ["ful_1"]),
        src("refund-issued", ["st_1:rfr_1"]),
      ],
      [`${ORDER_CONFIRMATION}|order_1`]
    )
    expect(await recoverMissedMails(f.deps)).toBe(3)
    expect(f.ensured).toEqual([
      `${ORDER_CONFIRMATION}|order_2`,
      "order-shipped|ful_1",
      "refund-issued|st_1:rfr_1",
    ])
    expect(f.warns.join("\n")).toContain("notification.recovered_missing")
  })
  it("is idempotent: a second run writes nothing", async () => {
    const f = fake([src(ORDER_CONFIRMATION, ["order_2"])], [])
    await recoverMissedMails(f.deps)
    expect(await recoverMissedMails(f.deps)).toBe(0)
    expect(f.ensured).toHaveLength(1)
  })
  it("leaves a grace period and a bounded look-back", async () => {
    const seen: Date[][] = []
    const f = fake(
      [{ template: "t", list: async (a, b) => (seen.push([a, b]), []) }],
      []
    )
    await recoverMissedMails(f.deps)
    const now = Date.parse("2026-12-13T10:00:00Z")
    expect(seen[0][1].getTime()).toBe(now - RECOVERY_GRACE_SECONDS * 1000)
    expect(seen[0][0].getTime()).toBe(now - RECOVERY_WINDOW_SECONDS * 1000)
  })
  it("a race with the subscriber (row created meanwhile) is not counted", async () => {
    const f = fake([src(ORDER_CONFIRMATION, ["order_3"])], [])
    f.deps.ensureDispatch = async () => ({ id: "d", created: false })
    expect(await recoverMissedMails(f.deps)).toBe(0)
  })
  it("a failing source is logged and the others still run; never throws", async () => {
    const f = fake(
      [
        {
          template: "bad",
          list: async () => {
            throw new Error("db down")
          },
        },
        src("privacy-completed", ["st:pr_1"]),
      ],
      []
    )
    await expect(recoverMissedMails(f.deps)).resolves.toBe(1)
    expect(f.errors.join("\n")).toContain("notification.recovery_failed")
  })
})

describe("recoverySources wiring", () => {
  const paid = (id: string) => ({
    id,
    payment_collections: [
      {
        status: "completed",
        payments: [
          {
            provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
            captured_at: "2026-12-13T08:00:00Z",
          },
        ],
      },
    ],
  })
  const since = new Date("2026-12-11T10:00:00Z")
  const until = new Date("2026-12-13T09:55:00Z")

  function wiring() {
    const graphs: any[] = []
    const sqls: { sql: string; b: unknown[] }[] = []
    const query = {
      graph: async (q: any) => {
        graphs.push(q)
        if (q.entity === "fulfillment")
          return {
            data: [
              { id: "ful_1", canceled_at: null },
              { id: "ful_2", canceled_at: "2026-12-12T00:00:00Z" },
            ],
          }
        if (q.filters.canceled_at)
          return { data: [paid("order_c"), { id: "order_u" }] }
        return { data: [paid("order_p")] }
      },
    }
    const pg = {
      raw: async (sql: string, b: unknown[] = []) => {
        sqls.push({ sql, b })
        return { rows: [{ id: `${b[0]}_1`, store_id: "st" }] }
      },
    }
    return { sources: recoverySources(query, pg), graphs, sqls }
  }

  it("covers every customer template", () => {
    expect(wiring().sources.map((s) => s.template)).toEqual([
      "order-confirmation",
      "order-cancelled",
      "order-shipped",
      "refund-issued",
      "return-approved",
      "return-rejected",
      "return-received",
      "privacy-completed",
    ])
  })
  it("orders: paid only, by created_at or canceled_at", async () => {
    const w = wiring()
    expect(await w.sources[0].list(since, until)).toEqual(["order_p"])
    expect(await w.sources[1].list(since, until)).toEqual(["order_c"])
    expect(w.graphs[0].filters).toEqual({
      created_at: { $gte: since, $lte: until },
    })
    expect(w.graphs[1].filters).toEqual({
      canceled_at: { $gte: since, $lte: until },
    })
  })
  it("shipments: shipped in the window, cancelled fulfillments left out", async () => {
    const w = wiring()
    expect(await w.sources[2].list(since, until)).toEqual(["ful_1"])
    expect(w.graphs[0].filters).toEqual({
      shipped_at: { $gte: since, $lte: until },
    })
  })
  it("refund, return, privacy: store-scoped subjects by status", async () => {
    const w = wiring()
    expect(await w.sources[3].list(since, until)).toEqual(["st:succeeded_1"])
    expect(await w.sources[4].list(since, until)).toEqual(["st:authorised_1"])
    expect(await w.sources[7].list(since, until)).toEqual(["st:completed_1"])
    expect(w.sqls[0].sql).toContain(`from "refund_request"`)
    expect(w.sqls[1].sql).toContain(`from "return_request"`)
    expect(w.sqls[2].sql).toContain(`from "privacy_request"`)
    expect(w.sqls[0].b).toEqual(["succeeded", since, until, RECOVERY_PAGE, 0])
  })
  it("pages until a short page", async () => {
    let calls = 0
    const pg = {
      raw: async () => {
        calls++
        return {
          rows:
            calls === 1
              ? Array.from({ length: RECOVERY_PAGE }, (_, i) => ({
                  id: `r${i}`,
                  store_id: "st",
                }))
              : [],
        }
      },
    }
    const s = recoverySources({ graph: async () => ({ data: [] }) }, pg)
    expect(await s[3].list(since, until)).toHaveLength(RECOVERY_PAGE)
    expect(calls).toBe(2)
  })
})
