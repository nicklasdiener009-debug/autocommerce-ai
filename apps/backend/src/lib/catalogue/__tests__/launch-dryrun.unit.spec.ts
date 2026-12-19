import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  DEFAULT_CONFIG,
  evaluateFeed,
  parseMinor,
  renderReport,
} from "../launch-dryrun"

const BASE =
  "product_id,variant_id,sku,ean,size,name_de,name_nl,description_de,brand,category,images,net_price,currency,availability,qty,updated_at"
const G =
  "manufacturer_name,manufacturer_address,manufacturer_contact,manufacturer_country,eu_rp_name,eu_rp_address,eu_rp_contact,eu_rp_country,warning_de,warning_nl"
// Valid EU manufacturer cells: fixtures carry real GPSR data, the gate stays on.
const GOOD = "Acme BV,1 Straat 2 Utrecht NL,hi@acme.example,NL,,,,,,"
const HEAD = `${BASE},${G}\n`
const bare = (sku: string, price: string, qty = "5", cat = "c", img = "i") =>
  `P,${sku},${sku},,S,n,n,d,b,${cat},${img},"${price}",EUR,auf Lager,${qty},2026-11-20T08:01:00Z`
const row = (sku: string, price: string, qty = "5", cat = "c", img = "i") =>
  `${bare(sku, price, qty, cat, img)},${GOOD}\n`
/** Adds the GPSR columns to a feed that has none (the bundled sample). */
const withGpsr = (csv: string) =>
  csv
    .trimEnd()
    .split("\n")
    .map((l, i) => `${l.replace(/\r$/, "")},${i === 0 ? G : GOOD}`)
    .join("\n") + "\n"

describe("launch dry run", () => {
  it("parses supplier decimals without floats", () => {
    expect(parseMinor("11,50")).toBe(1150)
    expect(parseMinor("11.5")).toBe(1150)
    expect(parseMinor("7")).toBe(700)
    expect(parseMinor("")).toBeNull()
    expect(parseMinor("abc")).toBeNull()
    expect(parseMinor("-1")).toBeNull()
  })

  it("gives every sellable variant a price at or above the 20% floor", () => {
    const r = evaluateFeed(HEAD + row("A", "11,50") + row("B", "40,00"))
    expect(r.unsellable).toBe(0)
    for (const v of r.variants) {
      expect(v.price_minor).not.toBeNull()
      expect(v.margin_bp as number).toBeGreaterThanOrEqual(2000)
    }
  })

  it("missing or zero cost is a breach and never sellable", () => {
    const r = evaluateFeed(
      HEAD + row("A", "") + row("B", "0,00") + row("C", "x")
    )
    expect(r.variants.map((v) => v.sellable)).toEqual([false, false, false])
    expect(r.variants[0].reasons).toContain("missing_cost")
    expect(r.variants[1].reasons).toContain("zero_cost")
    expect(r.variants[0].price_minor).toBeNull()
  })

  it("flags out of stock, missing image and category as notes only", () => {
    const [v] = evaluateFeed(HEAD + row("A", "10,00", "0", "", "")).variants
    expect(v.sellable).toBe(true)
    expect(v.notes).toEqual(
      expect.arrayContaining(["out_of_stock", "no_image", "no_category"])
    )
  })

  it("rejects a non-eur variant and a feed without required columns", () => {
    const r = evaluateFeed(HEAD + row("A", "10,00").replace("EUR", "USD"))
    expect(r.variants[0].reasons).toContain("unsupported_currency")
    expect(() => evaluateFeed("a,b\n1,2\n")).toThrow(/lacks column/)
  })

  it("runs on the bundled synthetic sample and renders a report", () => {
    const csv = readFileSync(
      join(__dirname, "../../../scripts/supplier-samples/acme-products.csv"),
      "utf8"
    )
    const r = evaluateFeed(withGpsr(csv))
    expect(r.total).toBeGreaterThan(0)
    const md = renderReport(r)
    expect(md).toContain("Catalogue launch dry run")
    expect(md).toContain("| line | sku |")
  })
})

describe("GPSR gate in the dry run (B168-11)", () => {
  const BARE_HEAD = BASE + "\n"
  const feed = (cells: string) =>
    `${BASE},${G}\n${bare("A", "11,50")},${cells}\n`
  const on = { ...DEFAULT_CONFIG, require_gpsr: true }
  it("missing data is unsellable with a visible reason", () => {
    const r = evaluateFeed(BARE_HEAD + bare("A", "11,50") + "\n", on)
    expect(r.variants[0].sellable).toBe(false)
    expect(r.variants[0].reasons).toContain("gpsr_missing")
    expect(renderReport(r)).toContain("gpsr_missing")
  })
  it("partial data is unsellable and names the field", () => {
    const r = evaluateFeed(feed("Acme BV,,,NL,,,,,,"), on)
    expect(r.variants[0].sellable).toBe(false)
    expect(r.variants[0].reasons.join()).toContain(
      "gpsr_invalid:manufacturer.address"
    )
  })
  it("non-EU manufacturer needs an EU responsible person", () => {
    const r = evaluateFeed(
      feed("Acme Ltd,1 Road London UK,hi@acme.example,GB,,,,,,"),
      on
    )
    expect(r.variants[0].reasons.join()).toContain(
      "gpsr_invalid:responsible_person"
    )
  })
  it("complete data is sellable, and the gate can be switched off", () => {
    const ok = evaluateFeed(feed(GOOD), on)
    expect(ok.variants[0].reasons).toEqual([])
    expect(ok.variants[0].sellable).toBe(true)
    const off = evaluateFeed(BARE_HEAD + bare("A", "11,50") + "\n", {
      ...DEFAULT_CONFIG,
      require_gpsr: false,
    })
    expect(off.variants[0].sellable).toBe(true)
  })
})
