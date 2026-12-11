import {
  ORDER_STATUS_LABELS,
  SupportToolError,
  SupportToolRunner,
  TOOLS_BY_CATEGORY,
  isGrounding,
  medusaOrderFacts,
  selectKnowledge,
  type OrderFactsPort,
} from "../tools"
import { SUPPORT_CATEGORIES, type KnowledgeView } from "../types"

const NOW = new Date("2026-12-11T12:00:00Z")
const k = (over: Partial<KnowledgeView> = {}): KnowledgeView => ({
  id: "kitem_1",
  key: "return_policy",
  store_id: null,
  market: null,
  language: "en",
  version: 1,
  status: "approved",
  body: "b",
  effective_from: new Date("2026-01-01T00:00:00Z"),
  review_by: null,
  ...over,
})
const scope = {
  store_id: "sc_a",
  market: "nl",
  language: "en" as const,
  now: NOW,
}

describe("knowledge selection (5.3)", () => {
  it("only approved, effective, unexpired items ground a draft", () => {
    expect(isGrounding(k(), NOW)).toBe(true)
    expect(isGrounding(k({ status: "draft" }), NOW)).toBe(false)
    expect(isGrounding(k({ status: "retired" }), NOW)).toBe(false)
    expect(
      isGrounding(k({ effective_from: new Date("2027-01-01") }), NOW)
    ).toBe(false)
    expect(isGrounding(k({ effective_from: NOW }), NOW)).toBe(true)
    expect(isGrounding(k({ review_by: NOW }), NOW)).toBe(false)
    expect(isGrounding(k({ review_by: new Date("2027-01-01") }), NOW)).toBe(
      true
    )
  })

  it("prefers store and market, then store, then market, then all stores", () => {
    const all = k({ id: "all" })
    const market = k({ id: "market", market: "nl" })
    const store = k({ id: "store", store_id: "sc_a" })
    const both = k({ id: "both", store_id: "sc_a", market: "nl" })
    expect(
      selectKnowledge([all, market, store, both], "return_policy", scope).item
        ?.id
    ).toBe("both")
    expect(
      selectKnowledge([all, market, store], "return_policy", scope).item?.id
    ).toBe("store")
    expect(
      selectKnowledge([all, market], "return_policy", scope).item?.id
    ).toBe("market")
    expect(
      selectKnowledge([market, all], "return_policy", scope).item?.id
    ).toBe("market")
    expect(selectKnowledge([all], "return_policy", scope).item?.id).toBe("all")
  })

  it("ignores other stores, markets, languages and keys", () => {
    const sel = selectKnowledge(
      [
        k({ store_id: "sc_b" }),
        k({ market: "de" }),
        k({ language: "nl" }),
        k({ key: "other" }),
      ],
      "return_policy",
      scope
    )
    expect(sel).toEqual({ key: "return_policy", item: null, conflict: false })
  })

  it("uses the highest effective version of a scope (M5)", () => {
    expect(
      selectKnowledge(
        [k({ id: "a", version: 1 }), k({ id: "b", version: 2 })],
        "return_policy",
        scope
      ).item?.id
    ).toBe("b")
    // A newer version that is not effective yet leaves the older one in force.
    expect(
      selectKnowledge(
        [
          k({ id: "a", version: 1 }),
          k({ id: "b", version: 2, effective_from: new Date("2027-01-01") }),
        ],
        "return_policy",
        scope
      ).item?.id
    ).toBe("a")
  })

  it("reports a conflict only for genuinely ambiguous items (same level and version), and uses neither", () => {
    const sel = selectKnowledge(
      [k({ id: "a", version: 1 }), k({ id: "b", version: 1 })],
      "return_policy",
      scope
    )
    expect(sel).toEqual({ key: "return_policy", item: null, conflict: true })
    // A more specific item resolves it.
    expect(
      selectKnowledge(
        [k({ id: "a" }), k({ id: "b" }), k({ id: "c", store_id: "sc_a" })],
        "return_policy",
        scope
      ).item?.id
    ).toBe("c")
  })
})

describe("tool runner", () => {
  const port = (): OrderFactsPort & { calls: string[] } => {
    const calls: string[] = []
    return {
      calls,
      async getOrderFacts(id) {
        calls.push(id)
        return { order_id: id, status: "completed", shipment: null }
      },
    }
  }

  it("has a fixed tool set per category; only order categories read orders", () => {
    for (const c of SUPPORT_CATEGORIES)
      expect(TOOLS_BY_CATEGORY[c]).toContain("knowledge.lookup")
    expect(TOOLS_BY_CATEGORY.payment).toEqual(["knowledge.lookup"])
    expect(TOOLS_BY_CATEGORY.privacy_request).toEqual(["knowledge.lookup"])
  })

  it("refuses tools outside the category and order tools without a verified order", async () => {
    const p = port()
    const r = new SupportToolRunner({
      category: "payment",
      verified_order_id: "o1",
      knowledge: [],
      scope,
      orderFacts: p,
    })
    await expect(r.orderStatus()).rejects.toThrow(SupportToolError)
    await expect(r.orderShipment()).rejects.toMatchObject({
      code: "tool_not_allowed",
    })
    const u = new SupportToolRunner({
      category: "order_status",
      verified_order_id: null,
      knowledge: [],
      scope,
      orderFacts: p,
    })
    await expect(u.orderStatus()).rejects.toMatchObject({
      code: "identity_not_verified",
    })
    expect(p.calls).toEqual([])
  })

  it("reads the verified order once and records every call", async () => {
    const p = port()
    const r = new SupportToolRunner({
      category: "order_status",
      verified_order_id: "o1",
      knowledge: [k()],
      scope,
      orderFacts: p,
    })
    expect(await r.orderStatus()).toBe("completed")
    expect(await r.orderShipment()).toBeNull()
    expect(r.lookupKnowledge("return_policy").item?.id).toBe("kitem_1")
    expect(p.calls).toEqual(["o1"])
    expect(r.calls.map((c) => c.tool)).toEqual([
      "order.status",
      "order.shipment",
      "knowledge.lookup",
    ])
  })

  it("ignores facts the port returns for a different order", async () => {
    const r = new SupportToolRunner({
      category: "order_status",
      verified_order_id: "o1",
      knowledge: [],
      scope,
      orderFacts: {
        getOrderFacts: async () => ({
          order_id: "o2",
          status: "completed",
          shipment: null,
        }),
      },
    })
    expect(await r.orderStatus()).toBeNull()
  })
})

describe("medusaOrderFacts", () => {
  it("maps Medusa order status and has no shipment source yet", async () => {
    const f = medusaOrderFacts({
      graph: async (c: any) => ({
        data:
          c.filters.id === "o1"
            ? [{ id: "o1", status: "pending" }]
            : c.filters.id === "o2"
              ? [{ id: "o2", status: "weird" }]
              : [],
      }),
    })
    expect(await f.getOrderFacts("o1")).toEqual({
      order_id: "o1",
      status: "pending",
      shipment: null,
    })
    expect((await f.getOrderFacts("o2"))?.status).toBe("unknown")
    expect(await f.getOrderFacts("o3")).toBeNull()
    expect(ORDER_STATUS_LABELS).toContain("unknown")
  })
})
