import { PricingError } from "../../../modules/pricing/errors"
import { marginAt, type ProposalInputs } from "../../../modules/pricing/rules"
import { COST_SOURCE_KEY } from "../../../workflows/pricing/cost-source"
import { previewBulkPrices } from "../../../workflows/pricing/bulk-prices"
import { STORE_PRICE_GATEWAY_KEY } from "../../../workflows/pricing/store-prices"
import {
  NOW,
  costModel,
  inputs,
} from "../../../workflows/pricing/__tests__/fixtures"
import { MARGIN_FLOOR_BP } from "../../pricing/margin-floor"
import {
  BULK_MAX_ROWS,
  bulkSummary,
  judgeBulkPrice,
  parseBulkRows,
  parseBulkText,
  priceToMinor,
} from "../bulk-prices"

/** B148-05 bulk price preview. FIXTURE cost data as the B130-06 margin spec. */

function floorPrice(i: ProposalInputs): number {
  for (let p = 1; p < 100_000; p++) {
    const m = marginAt(i, p, NOW).margin_bp
    if (m !== null && m >= MARGIN_FLOOR_BP) return p
  }
  throw new Error("no floor")
}
const FLOOR = floorPrice(inputs())
const euro = (minor: number) => (minor / 100).toFixed(2)

describe("parsing pasted rows", () => {
  it("reads SKU,price with dot, SKU;price and tab with decimal comma; skips header and blanks", () => {
    expect(
      parseBulkText("sku,price\nA-1,12.95\n\nB-2;12,5\nC-3\t7\nD-4")
    ).toEqual([
      { sku: "A-1", price: "12.95" },
      { sku: "B-2", price: "12,5" },
      { sku: "C-3", price: "7" },
      { sku: "D-4", price: "" },
    ])
  })

  it("only a first line like 'sku,price' is a header; SKUs starting with SKU are rows", () => {
    expect(parseBulkText("SKU-1,10\nSKU-2,11")).toHaveLength(2)
    expect(parseBulkText("SKU;Preis\nA,1")).toEqual([{ sku: "A", price: "1" }])
    expect(parseBulkText("A,1\nsku,price")).toHaveLength(2)
  })

  it("converts euro prices to cents exactly and refuses anything else", () => {
    expect(priceToMinor("12.95")).toBe(1295)
    expect(priceToMinor("12,5")).toBe(1250)
    expect(priceToMinor("7")).toBe(700)
    expect(priceToMinor(9.99)).toBe(999)
    for (const bad of [
      "",
      "0",
      "0.00",
      "-1",
      "1.999",
      "1e3",
      "1.000,00",
      "abc",
      0,
      -5,
      NaN,
    ])
      expect(priceToMinor(bad as never)).toBeNull()
  })

  it("flags invalid SKUs, invalid prices and duplicate SKUs (case-insensitive, later rows)", () => {
    expect(
      parseBulkRows([
        { sku: "A-1", price: "10" },
        { sku: "bad sku", price: "10" },
        { sku: "B-2", price: "x" },
        { sku: "a-1", price: "11" },
      ]).map((r) => r.problem)
    ).toEqual([null, "invalid_sku", "invalid_price", "duplicate_sku"])
  })
})

describe("judging one price against the 20 % floor", () => {
  it("passes at the floor price and refuses one cent below", () => {
    const at = judgeBulkPrice(FLOOR, inputs(), NOW)
    expect(at).toMatchObject({ status: "pass", floor_bp: 2000, code: null })
    expect(at.margin_bp).toBeGreaterThanOrEqual(2000)
    const below = judgeBulkPrice(FLOOR - 1, inputs(), NOW)
    expect(below.status).toBe("below_margin_floor")
    expect(below.margin_bp).toBeLessThan(2000)
  })

  it("a missing cost component is a breach, never a pass", () => {
    const missing = inputs("acstore_a", "variant_1", {
      cost_model: costModel("acstore_a", "variant_1", {
        supplier_shipping: null,
      }),
    })
    expect(judgeBulkPrice(FLOOR * 10, missing, NOW)).toMatchObject({
      status: "cost_data_missing",
      code: "cost_incomplete",
      margin_bp: null,
    })
  })
})

/** Fake container: a store, variants by SKU, current prices, a cost source. */
function container(opts: {
  variants: { id: string; sku: string; product_id: string }[]
  current?: Record<string, number | null>
  derive?: (variant_id: string) => Promise<{ inputs: ProposalInputs }>
}) {
  const reg: Record<string, unknown> = {
    query: {
      graph: async (q: any) => ({
        data: opts.variants.filter((v) => q.filters.sku.includes(v.sku)),
      }),
    },
    [STORE_PRICE_GATEWAY_KEY]: {
      store: async (id: string) => ({ id, market: "nl", currency: "eur" }),
      read: async (_s: string, v: string) => opts.current?.[v] ?? null,
    },
    [COST_SOURCE_KEY]: {
      derive:
        opts.derive ??
        (async (_store: unknown, v: string) => ({
          inputs: inputs("acstore_a", v),
        })),
    },
  }
  return {
    resolve: (k: string) => {
      if (!(k in reg)) throw new Error(`unbound ${k}`)
      return reg[k]
    },
  }
}

describe("previewBulkPrices (server-side judgement per row)", () => {
  const variants = [
    { id: "variant_ok", sku: "OK-1", product_id: "prod_a" },
    { id: "variant_low", sku: "LOW-1", product_id: "prod_a" },
    { id: "variant_live", sku: "LIVE-1", product_id: "prod_live" },
    { id: "variant_nocost", sku: "NOCOST-1", product_id: "prod_b" },
    { id: "variant_same", sku: "SAME-1", product_id: "prod_b" },
  ]
  const run = (
    text: string,
    extra: Parameters<typeof container>[0] = { variants }
  ) =>
    previewBulkPrices(container(extra) as never, {
      store_id: "acstore_a",
      rows: parseBulkText(text),
      isLive: async (p) => p === "prod_live",
      now: NOW,
    })

  it("gives every row a status; only rows at or above the floor pass", async () => {
    const out = await run(
      [
        `OK-1,${euro(FLOOR)}`,
        `LOW-1,${euro(FLOOR - 1)}`,
        `LIVE-1,${euro(FLOOR * 2)}`,
        `NOCOST-1,${euro(FLOOR * 2)}`,
        `SAME-1,${euro(1500)}`,
        `GHOST-1,10`,
        `OK-1,99`,
        `bad sku,1`,
      ].join("\n"),
      {
        variants,
        current: { variant_ok: 1000, variant_same: 1500 },
        derive: async (_s: unknown, v: string) => {
          if (v === "variant_nocost")
            throw new PricingError("cost_unavailable", 409, "no offer")
          return { inputs: inputs("acstore_a", v) }
        },
      } as never
    )
    expect(out.rows.map((r) => [r.sku, r.status])).toEqual([
      ["OK-1", "pass"],
      ["LOW-1", "below_margin_floor"],
      ["LIVE-1", "approval_required"],
      ["NOCOST-1", "cost_data_missing"],
      ["SAME-1", "unchanged"],
      ["GHOST-1", "unknown_sku"],
      ["OK-1", "duplicate_sku"],
      ["bad sku", "invalid_sku"],
    ])
    const ok = out.rows[0]
    expect(ok).toMatchObject({
      variant_id: "variant_ok",
      current_minor: 1000,
      new_minor: FLOOR,
      floor_bp: 2000,
    })
    expect(ok.margin_bp).toBeGreaterThanOrEqual(2000)
    expect(out.rows[3].code).toBe("cost_unavailable")
    expect(out.summary).toMatchObject({ total: 8, passing: 1 })
    expect(bulkSummary(out.rows).by_status.below_margin_floor).toBe(1)
  })

  it("a non-pricing error fails the whole preview (fail closed)", async () => {
    await expect(
      run(`OK-1,${euro(FLOOR)}`, {
        variants,
        derive: async () => {
          throw new Error("db down")
        },
      } as never)
    ).rejects.toThrow("db down")
  })

  it("caps the batch size", () => {
    expect(BULK_MAX_ROWS).toBe(500)
  })
})
