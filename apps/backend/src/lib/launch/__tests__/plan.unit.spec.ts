import { evidenceHash } from "../evidence"
import { productStatusAfter, publicationPlan, rollbackPlan } from "../plan"
import type { PublicationEvent, StoreState } from "../types"
import { HASH, NOW, evidenceInputs, price } from "../__fixtures__/inputs"

const none: StoreState = { linked: false, prices: [] }
const live: StoreState = {
  linked: true,
  prices: [price("variant_1", "2500"), price("variant_2", "3000")],
}
const ctx = { store_id: "store_a", other_live_store_ids: [] as string[] }

describe("productStatusAfter", () => {
  it("is published when a store is live, else draft", () => {
    expect(productStatusAfter([])).toBe("draft")
    expect(productStatusAfter(["store_a"])).toBe("published")
    expect(productStatusAfter(["store_a", "store_b"])).toBe("published")
  })
})

describe("publicationPlan", () => {
  it("publish: prices, then the link, then the status", () => {
    expect(publicationPlan(none, live, ctx)).toEqual([
      {
        kind: "set_store_prices",
        store_id: "store_a",
        prices: [price("variant_1", "2500"), price("variant_2", "3000")],
      },
      { kind: "link_store", store_id: "store_a" },
      { kind: "set_product_status", status: "published" },
    ])
  })

  it("publish where the store link already exists sets prices and status only", () => {
    const linked = { linked: true, prices: [] }
    expect(publicationPlan(linked, live, ctx).map((s) => s.kind)).toEqual([
      "set_store_prices",
      "set_product_status",
    ])
  })

  it("unpublish of the last store: unlink, keep prices, status draft", () => {
    expect(publicationPlan(live, { ...live, linked: false }, ctx)).toEqual([
      { kind: "unlink_store", store_id: "store_a" },
      { kind: "set_product_status", status: "draft" },
    ])
  })

  it("unpublish while another store is live keeps the product published", () => {
    const plan = publicationPlan(
      live,
      { ...live, linked: false },
      { store_id: "store_a", other_live_store_ids: ["store_b"] }
    )
    expect(plan[plan.length - 1]).toEqual({
      kind: "set_product_status",
      status: "published",
    })
    expect(JSON.stringify(plan)).not.toContain("store_b")
  })

  it("ignores this store in the list of other live stores", () => {
    const plan = publicationPlan(
      live,
      { ...live, linked: false },
      { store_id: "store_a", other_live_store_ids: ["store_a"] }
    )
    expect(plan[plan.length - 1]).toEqual({
      kind: "set_product_status",
      status: "draft",
    })
  })

  it("a price change writes only the changed rows", () => {
    const changed = {
      linked: true,
      prices: [price("variant_1", "2500"), price("variant_2", "3200")],
    }
    expect(publicationPlan(live, changed, ctx)).toEqual([
      {
        kind: "set_store_prices",
        store_id: "store_a",
        prices: [price("variant_2", "3200")],
      },
      { kind: "set_product_status", status: "published" },
    ])
  })

  it("a variant that loses a row is removed, then its intended rows written again", () => {
    const before = {
      linked: true,
      prices: [
        price("variant_1", "2500"),
        price("variant_1", "2700", "de"),
        price("variant_2", "3000"),
      ],
    }
    expect(publicationPlan(before, live, ctx)).toEqual([
      {
        kind: "remove_store_prices",
        store_id: "store_a",
        variant_ids: ["variant_1"],
      },
      {
        kind: "set_store_prices",
        store_id: "store_a",
        prices: [price("variant_1", "2500")],
      },
      { kind: "set_product_status", status: "published" },
    ])
  })

  it("going offline and dropping prices unlinks before removing prices", () => {
    expect(publicationPlan(live, none, ctx).map((s) => s.kind)).toEqual([
      "unlink_store",
      "remove_store_prices",
      "set_product_status",
    ])
  })

  it("no change still ends with the recalculated status", () => {
    expect(publicationPlan(live, live, ctx)).toEqual([
      { kind: "set_product_status", status: "published" },
    ])
  })
})

describe("rollbackPlan", () => {
  const event = (
    status: PublicationEvent["status"],
    before: StoreState
  ): PublicationEvent => ({
    id: "pev_1",
    link_id: "splink_1",
    product_id: "prod_1",
    store_id: "store_a",
    kind: "publish",
    approval_id: "appr_1",
    status,
    before: { product_status: "draft", store: before },
    intended: { product_status: "published", store: live },
    after: { product_status: "published", store: live },
    actor_type: "admin",
    actor_id: "user_1",
    created_at: NOW,
    finished_at: NOW,
  })

  it("restores the stored before state of that store", () => {
    expect(rollbackPlan(event("applied", none), live, [])).toEqual([
      { kind: "unlink_store", store_id: "store_a" },
      {
        kind: "remove_store_prices",
        store_id: "store_a",
        variant_ids: ["variant_1", "variant_2"],
      },
      { kind: "set_product_status", status: "draft" },
    ])
  })

  it("keeps the product published when another store went live since", () => {
    const plan = rollbackPlan(event("applied", none), live, ["store_b"])!
    expect(plan[plan.length - 1]).toEqual({
      kind: "set_product_status",
      status: "published",
    })
    expect(JSON.stringify(plan)).not.toContain("store_b")
  })

  it("restores old prices from the current state", () => {
    const older = {
      linked: true,
      prices: [price("variant_1", "2400"), price("variant_2", "3000")],
    }
    expect(rollbackPlan(event("applied", older), live, [])).toEqual([
      {
        kind: "set_store_prices",
        store_id: "store_a",
        prices: [price("variant_1", "2400")],
      },
      { kind: "set_product_status", status: "published" },
    ])
  })

  it.each(["pending", "failed"] as const)("refuses a %s event", (status) => {
    expect(rollbackPlan(event(status, none), live, [])).toBeNull()
  })
})

describe("evidenceHash", () => {
  it("is a hex SHA-256 and stable", () => {
    const h = evidenceHash(evidenceInputs())
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(evidenceHash(evidenceInputs())).toBe(h)
  })

  it.each([
    ["store", { store_id: "store_b" }],
    ["link", { link_id: "splink_2" }],
    ["validation run", { validation_run_id: "vrun_2" }],
    ["catalogue hash", { catalogue_hash: HASH.replace(/^c/, "d") }],
    [
      "amount",
      {
        prices: [
          { ...price("variant_1", "2501"), margin_bp: 3100 },
          { ...price("variant_2", "3000"), margin_bp: 3400 },
        ],
      },
    ],
    [
      "margin",
      {
        prices: [
          { ...price("variant_1", "2500"), margin_bp: 3000 },
          { ...price("variant_2", "3000"), margin_bp: 3400 },
        ],
      },
    ],
    [
      "VAT basis",
      {
        prices: [
          {
            ...price("variant_1", "2500"),
            tax_inclusive: false,
            margin_bp: 3100,
          },
          { ...price("variant_2", "3000"), margin_bp: 3400 },
        ],
      },
    ],
    [
      "market",
      {
        prices: [
          { ...price("variant_1", "2500", "de"), margin_bp: 3100 },
          { ...price("variant_2", "3000"), margin_bp: 3400 },
        ],
      },
    ],
  ])("changes with the %s", (_name, patch) => {
    expect(evidenceHash(evidenceInputs(patch))).not.toBe(
      evidenceHash(evidenceInputs())
    )
  })

  it("ignores fields outside the evidence", () => {
    const extra = {
      ...evidenceInputs(),
      created_at: NOW,
      readiness: [],
    } as ReturnType<typeof evidenceInputs>
    expect(evidenceHash(extra)).toBe(evidenceHash(evidenceInputs()))
  })
})
