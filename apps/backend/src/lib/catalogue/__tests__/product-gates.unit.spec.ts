import { readFileSync } from "node:fs"
import { join } from "node:path"
import { gapReport, productGaps } from "../product-gates"

const safety = {
  manufacturer: {
    name: "Maker",
    address: "1 Example Road, City",
    contact: "safety@maker.example.test",
    country: "DE",
  },
}
const ok = {
  safety,
  images: ["https://img.example.test/a.jpg"],
  prices_minor: [1999],
  costs_minor: [900],
}

describe("productGaps (B184-05)", () => {
  it("passes a complete product", () => {
    expect(productGaps(ok)).toEqual([])
  })
  it.each([
    [
      "safety missing",
      { ...ok, safety: undefined },
      ["gpsr_missing", "no_origin"],
    ],
    ["no images", { ...ok, images: [" "] }, ["no_images"]],
    ["no price", { ...ok, prices_minor: [1999, 0] }, ["no_price"]],
    ["NaN price", { ...ok, prices_minor: [Number.NaN] }, ["no_price"]],
    ["no variants", { ...ok, prices_minor: [] }, ["no_price"]],
    ["no cost", { ...ok, costs_minor: [null] }, ["no_cost"]],
    ["explicit origin overrides", { ...ok, origin: "cn" }, []],
  ])("%s", (_n, input, gaps) => {
    expect(productGaps(input as any)).toEqual(gaps)
  })
  it("cost is only checked when given", () => {
    expect(productGaps({ ...ok, costs_minor: undefined })).toEqual([])
  })
  it("reports every gap of the seeded demo feed", () => {
    const feed = JSON.parse(
      readFileSync(
        join(
          __dirname,
          "../../../scripts/catalogue-samples/demo-supplier.json"
        ),
        "utf8"
      )
    )
    const rows = feed.products.map((p: any) => ({
      id: p.external_id,
      gaps: productGaps({
        safety: p.safety,
        images: p.images ?? [],
        prices_minor: p.variants.map((v: any) =>
          v.prices?.[0] ? Math.round(Number(v.prices[0].amount) * 100) : null
        ),
      }),
    }))
    const report = gapReport(rows)
    expect(report).toContain(`Products checked: ${rows.length}`)
    // The seeded demo feed has no GPSR data: the report must say so.
    expect(rows.every((r: any) => r.gaps.includes("gpsr_missing"))).toBe(true)
    process.stdout.write(report)
  })
})
