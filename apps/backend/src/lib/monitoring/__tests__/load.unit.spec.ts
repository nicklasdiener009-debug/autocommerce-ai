import type { StoreProfile } from "../../launch/types"
import {
  loadInputs,
  monitoringReport,
  rowMarkets,
  type MonitoringPorts,
} from "../load"

const store = (id: string, over: Partial<StoreProfile> = {}): StoreProfile => ({
  id,
  sales_channel_id: `sc_${id}`,
  publishable_key_id: `apk_${id}`,
  price_list_id: `plist_${id}`,
  market: "nl",
  currency: "eur",
  locales: ["nl-NL"],
  storefront_url: "https://nl.example.test",
  publication_enabled: true,
  restart_required: false,
  measurement_cart_counts_enabled: false,
  created_at: "2026-12-11T00:00:00.000Z",
  ...over,
})

function ports(over: Partial<MonitoringPorts> = {}) {
  const calls: string[] = []
  const p: MonitoringPorts = {
    now: () => new Date("2026-12-11T12:00:00.000Z"),
    listStores: async () => [store("a"), store("b", { market: "de" })],
    storeProblems: async (s) => (s.id === "b" ? ["price_list_not_active"] : []),
    channelProducts: async (sc) =>
      sc === "sc_a"
        ? [
            { id: "prod_1", status: "published", variant_ids: ["v1"] },
            { id: "prod_draft", status: "draft", variant_ids: ["v9"] },
          ]
        : [{ id: "prod_1", status: "published", variant_ids: ["v1"] }],
    storePriceRows: async (s) =>
      s.id === "a"
        ? [{ variant_id: "v1", region_id: null }]
        : [{ variant_id: "v1", region_id: "reg_nl" }],
    regionCountries: async () =>
      new Map([
        ["reg_nl", ["nl"]],
        ["reg_de", ["de", "at"]],
      ]),
    linksOf: async (ids) => {
      calls.push(`linksOf:${ids.join(",")}`)
      return ids.includes("prod_1")
        ? [{ id: "splink_1", product_id: "prod_1" }]
        : []
    },
    eligibility: async (link, s) => {
      calls.push(`eligibility:${link}:${s}`)
      return s === "a"
        ? { eligible: true, reasons: [] }
        : { eligible: false, reasons: ["no_finished_run"] }
    },
    freshness: async (link) => {
      calls.push(`freshness:${link}`)
      return { stock: "fresh", cost: "stale" }
    },
    ...over,
  }
  return { p, calls }
}

describe("rowMarkets", () => {
  const regions = new Map([["reg_de", ["de", "at"]]])
  it("a row without a region prices every market of the store", () => {
    expect(rowMarkets({ region_id: null }, ["nl"], regions)).toEqual(["nl"])
  })
  it("a region row prices only the markets it serves", () => {
    expect(rowMarkets({ region_id: "reg_de" }, ["nl"], regions)).toEqual([])
    expect(rowMarkets({ region_id: "reg_de" }, ["de"], regions)).toEqual(["de"])
    expect(rowMarkets({ region_id: "reg_x" }, ["de"], regions)).toEqual([])
  })
})

describe("loadInputs", () => {
  it("builds one input per live product and store, reading each link once", async () => {
    const { p, calls } = ports()
    const inputs = await loadInputs(p)
    expect(inputs).toEqual([
      {
        product_id: "prod_1",
        store_id: "a",
        published: true,
        linked: true,
        variant_ids: ["v1"],
        markets: ["nl"],
        prices: [{ variant_id: "v1", market: "nl" }],
        links: [
          {
            link_id: "splink_1",
            eligible: true,
            reasons: [],
            stock: "fresh",
            cost: "stale",
          },
        ],
        setup_problems: [],
      },
      {
        product_id: "prod_1",
        store_id: "b",
        published: true,
        linked: true,
        variant_ids: ["v1"],
        markets: ["de"],
        prices: [],
        links: [
          {
            link_id: "splink_1",
            eligible: false,
            reasons: ["no_finished_run"],
            stock: "fresh",
            cost: "stale",
          },
        ],
        setup_problems: ["price_list_not_active"],
      },
    ])
    expect(calls).toEqual([
      "linksOf:prod_1",
      "freshness:splink_1",
      "eligibility:splink_1:a",
      "eligibility:splink_1:b",
    ])
  })

  it("reads only the asked store and skips stores with nothing live", async () => {
    const { p } = ports({
      channelProducts: async (sc) =>
        sc === "sc_a"
          ? [{ id: "prod_d", status: "draft", variant_ids: [] }]
          : [],
    })
    expect(await loadInputs(p)).toEqual([])
    const { p: q } = ports()
    expect(
      (await loadInputs(q, { store_id: "b" })).map((i) => i.store_id)
    ).toEqual(["b"])
  })
})

describe("monitoringReport", () => {
  it("returns the findings and the generated-at time, filtered by severity", async () => {
    const { p } = ports()
    const all = await monitoringReport(p)
    expect(all.generated_at).toBe("2026-12-11T12:00:00.000Z")
    expect(all.findings.map((f) => [f.store_id, f.code, f.severity])).toEqual([
      ["a", "cost_stale", "medium"],
      ["b", "store_misconfigured", "high"],
      ["b", "store_price_missing", "high"],
      ["b", "validation_expired", "medium"],
      ["b", "cost_stale", "medium"],
    ])
    const high = await monitoringReport(p, { severity: "high" })
    expect(high.findings.every((f) => f.severity === "high")).toBe(true)
    expect(high.findings).toHaveLength(2)
  })
})
