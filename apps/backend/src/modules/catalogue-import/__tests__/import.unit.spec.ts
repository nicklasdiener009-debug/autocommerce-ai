import { readFileSync } from "node:fs"
import { join } from "node:path"
import { neutraliseCell, parseCsv, toCsv } from "../lib/csv"
import { FeedParseError, detectFormat, parseFeed } from "../lib/parse"
import {
  planProduct,
  type CatalogueState,
  type ExistingProduct,
} from "../lib/plan"
import { countRecords, reportCsv, type ImportReport } from "../lib/report"
import {
  defaultHandle,
  legacyDefaultHandle,
  imageError,
  parseImageHosts,
  validateFeed,
} from "../lib/validate"
import { parseCliArgs } from "../../../scripts/catalogue-import"
import { isContention } from "../lib/run"
import { MedusaError } from "@medusajs/framework/utils"

const SAMPLES = join(__dirname, "../../../scripts/catalogue-samples")
const SAFETY = {
  manufacturer: {
    name: "Example Maker Ltd",
    address: "1 Example Road, Shenzhen",
    contact: "safety@maker.example.test",
    country: "CN",
  },
  responsible_person: {
    name: "Example EU Rep BV",
    address: "Teststraat 1, 1234 AB Teststad",
    contact: "rep@eu.example.test",
    country: "NL",
  },
  warnings: {
    "de-DE": "Nicht für Kinder unter 3 Jahren.",
    "nl-NL": "Niet geschikt voor kinderen onder 3 jaar.",
  },
}
// Fixtures carry valid GPSR data (B168-11): the gate is never switched off.
const sampleJson = () => {
  const f = JSON.parse(
    readFileSync(join(SAMPLES, "demo-supplier.json"), "utf8")
  )
  for (const p of f.products) p.safety = structuredClone(SAFETY)
  return f
}
const sampleCsv = () => readFileSync(join(SAMPLES, "demo-supplier.csv"), "utf8")
// The CSV format has no GPSR columns (JSON only), so a parsed CSV feed gets the
// safety block here; the gate stays on.
const withSafety = <T extends { items: { raw: unknown }[] }>(parsed: T): T => {
  for (const i of parsed.items) (i.raw as any).safety = structuredClone(SAFETY)
  return parsed
}
const opts = { imageHosts: ["img.example.test"] }

function validateJson(feed: unknown) {
  return validateFeed(parseFeed(JSON.stringify(feed), "json"), opts)
}
function codes(feed: unknown): string[] {
  return validateJson(feed).invalid.flatMap((i) => i.errors.map((e) => e.code))
}
function emptyState(): CatalogueState {
  return {
    owned: new Map(),
    handles: new Map(),
    skus: new Map(),
    titles: new Map(),
    categories: new Set(),
    translations: new Map(),
  }
}

describe("csv reader", () => {
  it("handles quotes, escaped quotes, newlines in quotes, CRLF and BOM", () => {
    const rows = parseCsv('﻿a,b\r\n"x, y","he said ""hi"""\n"multi\nline",z\n')
    expect(rows.map((r) => r.cells)).toEqual([
      ["a", "b"],
      ["x, y", 'he said "hi"'],
      ["multi\nline", "z"],
    ])
    expect(rows[2].line).toBe(3)
  })
  it("rejects malformed quoting with a line number", () => {
    expect(() => parseCsv('a,b\n"open,x\n')).toThrow(/unterminated/)
    expect(() => parseCsv('a,b\nx"y,z\n')).toThrow(/unexpected quote/)
    expect(() => parseCsv('a,b\n"x"y,z\n')).toThrow(/after a closing quote/)
  })
  it("neutralises formula injection in written CSV", () => {
    for (const bad of ["=1+1", "+cmd", "-2", "@SUM(A1)", "\tx", "\rx"]) {
      expect(neutraliseCell(bad).startsWith("'")).toBe(true)
    }
    expect(neutraliseCell("safe")).toBe("safe")
    expect(toCsv(["a"], [['=HYPERLINK("x")']])).toBe(
      'a\r\n"\'=HYPERLINK(""x"")"\r\n'
    )
  })
})

describe("parse", () => {
  it("detects the format from the explicit value or the file name", () => {
    expect(detectFormat(undefined, "feed.CSV")).toBe("csv")
    expect(detectFormat("json")).toBe("json")
    expect(() => detectFormat("xml")).toThrow(FeedParseError)
    expect(() => detectFormat(undefined, "feed.txt")).toThrow(FeedParseError)
  })
  it("gives a parse_error for malformed JSON without echoing input", () => {
    try {
      parseFeed('{"format": "x", secret', "json")
      fail("expected error")
    } catch (e) {
      expect((e as FeedParseError).fatal.code).toBe("parse_error")
      expect((e as Error).message).not.toContain("secret")
    }
  })
  it("rejects empty and oversized files", () => {
    expect(() => parseFeed("", "json")).toThrow(/empty/)
    expect(() => parseFeed("x".repeat(5 * 1024 * 1024 + 1), "csv")).toThrow(
      /exceeds/
    )
  })
  it("rejects unknown, duplicate and missing CSV columns and mixed sources", () => {
    const csv = sampleCsv()
    const [header, ...rest] = csv.split("\n")
    const err = (text: string) => {
      try {
        parseFeed(text, "csv")
      } catch (e) {
        return (e as FeedParseError).fatal.code
      }
      return "none"
    }
    expect(err(`${header},extra\n`)).toBe("unknown_column")
    expect(err(header.replace("sku,", "") + "\n")).toBe("missing_column")
    expect(err(`${header},sku\n`)).toBe("duplicate_column")
    expect(
      err(
        [header, rest[0], rest[1].replace("demo-csv-supplier", "other")].join(
          "\n"
        )
      )
    ).toBe("mixed_source")
    expect(err([header, "a,b"].join("\n"))).toBe("parse_error")
  })
  it("maps CSV rows to the same canonical shape as JSON and validates it", () => {
    const feed = validateFeed(withSafety(parseFeed(sampleCsv(), "csv")), opts)
    expect(feed.invalid).toEqual([])
    expect(feed.source.id).toBe("demo-csv-supplier")
    const socks = feed.valid[0].product
    expect(socks.variants).toHaveLength(3)
    expect(socks.options.map((o) => o.title)).toEqual([
      { "de-DE": "Größe", "nl-NL": "Maat" },
      { "de-DE": "Farbe", "nl-NL": "Kleur" },
    ])
    expect(socks.options[1].values).toHaveLength(2)
    expect(socks.variants[0]).toMatchObject({
      sku: "CS-2001-S-BLK",
      options: { Größe: "S", Farbe: "Schwarz" },
      prices: [{ currency: "eur", amount: "7.95" }],
      stock: 12,
    })
    expect(socks.content["nl-NL"]?.subtitle).toBe("Katoen, 2 paar")
    expect(feed.valid[1].product.content["de-DE"].subtitle).toBeUndefined()
    expect(feed.valid[0].handle).toMatch(/^[a-z0-9-]+-[0-9a-f]{8}$/)
    expect(feed.valid[0].handle).not.toMatch(/demo-csv-supplier|cs-2001/)
  })
  it("reports product fields that differ between rows of one product", () => {
    const lines = sampleCsv().trim().split("\n")
    lines[2] = lines[2].replace("/demo/socks.svg", "/demo/cap.svg")
    const feed = validateFeed(
      withSafety(parseFeed(lines.join("\n"), "csv")),
      opts
    )
    expect(feed.invalid[0].errors[0].code).toBe("inconsistent_product_field")
  })
})

describe("validate", () => {
  it("accepts the JSON sample", () => {
    const feed = validateJson(sampleJson())
    expect(feed.invalid).toEqual([])
    for (const v of feed.valid) {
      // B127-07: title slug + random suffix, never the source or supplier id.
      expect(v.handle).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*-[0-9a-f]{8}$/)
      expect(v.handle).not.toMatch(/demo-supplier|ds-100/)
    }
    expect(new Set(feed.valid.map((v) => v.handle)).size).toBe(2)
  })
  it("rejects a bad envelope as a whole", () => {
    expect(() => validateJson({ ...sampleJson(), format: "other" })).toThrow(
      FeedParseError
    )
    expect(() =>
      validateJson({ ...sampleJson(), source: { id: "Bad Id" } })
    ).toThrow(/source/)
    expect(() => validateJson({ ...sampleJson(), extra: 1 })).toThrow(
      FeedParseError
    )
  })
  it("reports missing fields per record and keeps valid records", () => {
    const f = sampleJson()
    delete f.products[0].content["de-DE"].title
    const feed = validateJson(f)
    expect(feed.valid.map((v) => v.product.external_id)).toEqual(["DS-1002"])
    expect(feed.invalid[0]).toMatchObject({ external_id: "DS-1001" })
    expect(feed.invalid[0].errors[0]).toMatchObject({
      code: "missing_field",
      path: "content.de-DE.title",
    })
  })
  it("rejects unknown fields (strict schema)", () => {
    const f = sampleJson()
    f.products[0].sales_channels = ["x"]
    expect(codes(f)).toContain("unknown_field")
  })
  it.each([
    ["-1.00", "invalid_price"],
    ["0", "invalid_price"],
    ["12.999", "invalid_price"],
    ["1e3", "invalid_price"],
    ["100000.01", "invalid_price"],
  ])("rejects price %s", (amount, code) => {
    const f = sampleJson()
    f.products[0].variants[0].prices[0].amount = amount
    expect(codes(f)).toContain(code)
  })
  it("rejects non-EUR currency and more than one price", () => {
    const f = sampleJson()
    f.products[0].variants[0].prices[0].currency = "usd"
    expect(codes(f)).toContain("invalid_currency")
    const g = sampleJson()
    g.products[0].variants[0].prices.push({ currency: "eur", amount: "1.00" })
    expect(codes(g)).toContain("invalid_price")
  })
  it("rejects invalid variants", () => {
    const unknownValue = sampleJson()
    unknownValue.products[0].variants[0].options = { Farbe: "Rot" }
    expect(codes(unknownValue)).toContain("invalid_variant")
    const sameCombo = sampleJson()
    sameCombo.products[0].variants[1].options = { Farbe: "Weiß" }
    expect(codes(sameCombo)).toContain("invalid_variant")
    const unknownOption = sampleJson()
    unknownOption.products[0].variants[0].options = {
      Farbe: "Weiß",
      Größe: "M",
    }
    expect(codes(unknownOption)).toContain("invalid_variant")
    const badStock = sampleJson()
    badStock.products[0].variants[0].stock = -1
    expect(codes(badStock)).toContain("invalid_stock")
    const badSku = sampleJson()
    badSku.products[0].variants[0].sku = "bad sku"
    expect(codes(badSku)).toContain("invalid_sku")
    const noVariants = sampleJson()
    noVariants.products[0].variants = []
    expect(codes(noVariants)).toContain("missing_field")
  })
  it("marks every product with a duplicate external id or SKU invalid", () => {
    const f = sampleJson()
    f.products[1].external_id = "DS-1001"
    const feed = validateJson(f)
    expect(feed.valid).toEqual([])
    expect(feed.invalid.map((i) => i.errors[0].code)).toEqual([
      "duplicate_external_id",
      "duplicate_external_id",
    ])
    const g = sampleJson()
    g.products[1].variants[0].sku = "DS-1001-WHT"
    expect(validateJson(g).invalid.map((i) => i.errors[0].code)).toEqual([
      "duplicate_sku",
      "duplicate_sku",
    ])
  })
  it("requires Dutch content to publish", () => {
    const f = sampleJson()
    delete f.products[0].content["nl-NL"]
    expect(codes(f)).toContain("missing_field")
    f.products[0].status = "draft"
    expect(validateJson(f).invalid).toEqual([])
  })
  it("rejects control characters in text", () => {
    const f = sampleJson()
    f.products[0].content["de-DE"].title = "Bad\u0007title"
    expect(codes(f)).toContain("invalid_value")
  })
  it("checks images against the allow-list", () => {
    const hosts = parseImageHosts(
      " img.example.test ,Bad Host,cdn.example.test"
    )
    expect(hosts).toEqual(["img.example.test", "cdn.example.test"])
    expect(imageError("/demo/mug.svg", hosts)).toBeNull()
    expect(imageError("https://img.example.test/a/b.webp", hosts)).toBeNull()
    expect(imageError("http://img.example.test/a.png", hosts)).toMatch(/https/)
    expect(imageError("https://evil.example.test/a.png", hosts)).toMatch(
      /allow-list/
    )
    expect(imageError("https://img.example.test/a.svg", hosts)).toMatch(/\.jpg/)
    expect(imageError("https://img.example.test/a.png?x=1", hosts)).toMatch(
      /query/
    )
    expect(imageError("https://u:p@img.example.test/a.png", hosts)).toMatch(
      /credentials/
    )
    expect(imageError("https://img.example.test:8443/a.png", hosts)).toMatch(
      /port/
    )
    expect(imageError("/etc/passwd", hosts)).not.toBeNull()
    expect(imageError("file:///etc/passwd", hosts)).toMatch(/https/)
  })
  it("builds a default handle from the title, never the supplier id (B127-07)", () => {
    expect(defaultHandle("Größe Äpfel-Tasse, weiß!", "0a1b2c3d")).toBe(
      "groesse-aepfel-tasse-weiss-0a1b2c3d"
    )
    expect(defaultHandle("Café crème", "00000000")).toBe("cafe-creme-00000000")
    expect(defaultHandle("***", "00000000")).toBe("product-00000000")
    expect(defaultHandle("x".repeat(200), "00000000")).toHaveLength(69)
    const a = defaultHandle("Becher")
    const b = defaultHandle("Becher")
    expect(a).toMatch(/^becher-[0-9a-f]{8}$/)
    expect(a).not.toBe(b)
    expect(legacyDefaultHandle("demo-supplier", "P_10.01:A")).toBe(
      "imp-demo-supplier-p-10-01-a"
    )
  })
})

describe("plan", () => {
  const flags = { confirm_updates: false, publish: false }
  const feed = () => validateJson(sampleJson())

  /** The state right after DS-1001 was imported (published). */
  function importedState(): CatalogueState {
    const p = sampleJson().products[0]
    const st = emptyState()
    const existing: ExistingProduct = {
      id: "prod_1",
      external_id: "demo-supplier:DS-1001",
      handle: "imp-demo-supplier-ds-1001",
      title: p.content["de-DE"].title,
      subtitle: p.content["de-DE"].subtitle,
      description: p.content["de-DE"].description,
      status: "published",
      thumbnail: "/demo/mug.svg",
      images: ["/demo/mug.svg"],
      category_handles: ["kitchen"],
      metadata: { ac_safety: p.safety },
      options: [
        {
          id: "opt_1",
          title: "Farbe",
          values: [
            { id: "ov_w", value: "Weiß" },
            { id: "ov_b", value: "Blau" },
          ],
        },
      ],
      variants: p.variants.map((v: any, i: number) => ({
        id: `var_${i}`,
        sku: v.sku,
        title: v.title["de-DE"],
        external_id: v.external_id,
        metadata: { ac_external_id: v.external_id },
        options: v.options,
        prices: [
          {
            id: `price_${i}`,
            currency_code: "eur",
            amount: Number(v.prices[0].amount),
            has_rules: false,
          },
        ],
        inventory_item_id: `iitem_${i}`,
        stocked_quantity: v.stock,
      })),
    }
    st.owned.set("DS-1001", existing)
    const t = (ref: string, id: string, locale: string, translations: any) =>
      st.translations.set(`${ref}|${id}|${locale}`, {
        id: `tr_${ref}_${id}_${locale}`,
        translations,
      })
    for (const locale of ["de-DE", "nl-NL"]) {
      const c = p.content[locale]
      t("product", "prod_1", locale, {
        title: c.title,
        subtitle: c.subtitle,
        description: c.description,
      })
      t("product_option", "opt_1", locale, {
        title: p.options[0].title[locale],
      })
      t("product_option_value", "ov_w", locale, {
        value: p.options[0].values[0][locale],
      })
      t("product_option_value", "ov_b", locale, {
        value: p.options[0].values[1][locale],
      })
      p.variants.forEach((v: any, i: number) =>
        t("product_variant", `var_${i}`, locale, { title: v.title[locale] })
      )
    }
    return st
  }

  it("creates new products as draft unless the publish flag is set", () => {
    const vp = feed().valid[0]
    const rec = planProduct("demo-supplier", vp, emptyState(), flags)
    expect(rec).toMatchObject({
      action: "create",
      result: "would_apply",
      target_status: "draft",
    })
    expect(rec.warnings.map((w) => w.code)).toEqual(["publish_skipped"])
    expect(
      planProduct("demo-supplier", vp, emptyState(), {
        ...flags,
        publish: true,
      }).target_status
    ).toBe("published")
  })
  it("flags a possible duplicate by German title", () => {
    const st = emptyState()
    st.titles.set("Import-Testbecher", "prod_other")
    const rec = planProduct("demo-supplier", feed().valid[0], st, flags)
    expect(rec.warnings.map((w) => w.code)).toContain("possible_duplicate")
  })
  it("never touches a product it does not own (handle or SKU taken)", () => {
    const st = emptyState()
    const taken = feed()
    st.handles.set(taken.valid[0].handle, {
      id: "prod_seed",
      external_id: null,
    })
    expect(
      planProduct("demo-supplier", taken.valid[0], st, flags)
    ).toMatchObject({ action: "conflict", result: "blocked" })
    const st2 = emptyState()
    st2.skus.set("DS-1001-WHT", {
      variant_id: "var_seed",
      product_id: "prod_seed",
    })
    const rec = planProduct("demo-supplier", feed().valid[0], st2, flags)
    expect(rec.action).toBe("conflict")
    expect(rec.errors[0].code).toBe("sku_taken")
  })
  it("plans a safety change (GPSR, B162-04b) only when the feed carries it", () => {
    const f = sampleJson()
    f.products[0].safety = SAFETY
    const vp = validateJson(f).valid[0]
    const noSafetyYet = importedState()
    noSafetyYet.owned.get("DS-1001")!.metadata = {}
    const rec = planProduct("demo-supplier", vp, noSafetyYet, {
      confirm_updates: true,
      publish: true,
    })
    expect(rec.changes.map((c) => c.field)).toEqual(["safety"])
    expect(rec.action).toBe("update")
    const same = importedState()
    same.owned.get("DS-1001")!.metadata = { ac_safety: vp.product.safety }
    expect(
      planProduct("demo-supplier", vp, same, flags).changes.map((c) => c.field)
    ).toEqual([])
  })
  it("stored safety info in another key order (jsonb) is not a change", () => {
    const vp = validateJson(sampleJson()).valid[0]
    const st = importedState()
    const reordered = JSON.parse(
      JSON.stringify(vp.product.safety, (_k, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).reverse())
          : v
      )
    )
    st.owned.get("DS-1001")!.metadata = { ac_safety: reordered }
    expect(
      planProduct("demo-supplier", vp, st, flags).changes.map((c) => c.field)
    ).not.toContain("safety")
  })
  it("is a no-op for an identical feed", () => {
    const rec = planProduct("demo-supplier", feed().valid[0], importedState(), {
      confirm_updates: true,
      publish: true,
    })
    expect(rec).toMatchObject({
      action: "unchanged",
      result: "no_change",
      changes: [],
    })
  })
  it("applies stock-only changes without confirmation", () => {
    const f = sampleJson()
    f.products[0].variants[0].stock = 3
    const rec = planProduct(
      "demo-supplier",
      validateJson(f).valid[0],
      importedState(),
      flags
    )
    expect(rec).toMatchObject({ action: "update_minor", result: "would_apply" })
    expect(rec.changes).toEqual([
      {
        field: "variant.stock",
        target: "DS-1001-WHT",
        old: 25,
        new: 3,
        minor: true,
      },
    ])
  })
  it("needs confirmation for price, content and translation changes", () => {
    const f = sampleJson()
    f.products[0].variants[0].prices[0].amount = "10.95"
    f.products[0].content["nl-NL"].title = "Nieuwe titel"
    const vp = validateJson(f).valid[0]
    const rec = planProduct("demo-supplier", vp, importedState(), flags)
    expect(rec).toMatchObject({
      action: "update",
      result: "needs_confirmation",
    })
    expect(rec.changes.map((c) => c.field).sort()).toEqual([
      "translation.nl-NL",
      "variant.price.eur",
    ])
    expect(
      rec.changes.find((c) => c.field === "variant.price.eur")
    ).toMatchObject({ old: "9.95", new: "10.95" })
    expect(
      planProduct("demo-supplier", vp, importedState(), {
        ...flags,
        confirm_updates: true,
      }).result
    ).toBe("would_apply")
  })
  it("treats a missing translation row as a minor repair", () => {
    const st = importedState()
    st.translations.delete("product|prod_1|nl-NL")
    const rec = planProduct("demo-supplier", feed().valid[0], st, flags)
    expect(rec).toMatchObject({ action: "update_minor", result: "would_apply" })
  })
  it("needs confirmation to unpublish and the publish flag to publish", () => {
    const f = sampleJson()
    f.products[0].status = "draft"
    const rec = planProduct(
      "demo-supplier",
      validateJson(f).valid[0],
      importedState(),
      flags
    )
    expect(rec).toMatchObject({
      action: "update",
      result: "needs_confirmation",
      target_status: "draft",
    })

    const st = importedState()
    st.owned.get("DS-1001")!.status = "draft"
    const noFlag = planProduct("demo-supplier", feed().valid[0], st, {
      confirm_updates: true,
      publish: false,
    })
    expect(noFlag).toMatchObject({
      action: "unchanged",
      target_status: "draft",
    })
    expect(noFlag.warnings.map((w) => w.code)).toContain("publish_skipped")
    const withFlag = planProduct("demo-supplier", feed().valid[0], st, {
      confirm_updates: true,
      publish: true,
    })
    expect(withFlag).toMatchObject({
      action: "update",
      result: "would_apply",
      target_status: "published",
    })
  })
  it("keeps the current status when the feed has none (AG7-04)", () => {
    const f = sampleJson()
    delete f.products[0].status
    f.products[0].variants[0].prices[0].amount = "10.95"
    const rec = planProduct(
      "demo-supplier",
      validateJson(f).valid[0],
      importedState(),
      {
        confirm_updates: true,
        publish: false,
      }
    )
    expect(rec).toMatchObject({ action: "update", target_status: "published" })
    expect(rec.changes.map((c) => c.field)).toEqual(["variant.price.eur"])
    // On create a missing status still means draft.
    expect(
      planProduct("demo-supplier", validateJson(f).valid[0], emptyState(), {
        confirm_updates: true,
        publish: true,
      }).target_status
    ).toBe("draft")
  })
  it("finishes a publish this import started as a minor repair (AG7-02)", () => {
    const st = importedState()
    const ex = st.owned.get("DS-1001")!
    ex.status = "draft"
    ex.metadata = {
      ac_import: {
        source: "demo-supplier",
        external_id: "DS-1001",
        pending_publish: true,
      },
      ac_safety: SAFETY,
    }
    const rec = planProduct("demo-supplier", feed().valid[0], st, {
      confirm_updates: false,
      publish: true,
    })
    expect(rec).toMatchObject({
      action: "update_minor",
      result: "would_apply",
      target_status: "published",
    })
  })
  it("blocks option structure changes and protects other prices", () => {
    const f = sampleJson()
    f.products[0].options[0].values.push({ "de-DE": "Rot", "nl-NL": "Rood" })
    expect(
      planProduct(
        "demo-supplier",
        validateJson(f).valid[0],
        importedState(),
        flags
      ).errors[0].code
    ).toBe("options_changed")

    const st = importedState()
    st.owned.get("DS-1001")!.variants[0].prices.push({
      id: "price_usd",
      currency_code: "usd",
      amount: 11,
      has_rules: false,
    })
    const g = sampleJson()
    g.products[0].variants[0].prices[0].amount = "10.95"
    const rec = planProduct("demo-supplier", validateJson(g).valid[0], st, {
      confirm_updates: true,
      publish: true,
    })
    expect(rec.errors[0].code).toBe("protected_prices")
  })
  it("keeps variants that are not in the feed", () => {
    const f = sampleJson()
    f.products[0].variants.pop()
    const rec = planProduct(
      "demo-supplier",
      validateJson(f).valid[0],
      importedState(),
      flags
    )
    expect(rec.action).toBe("unchanged")
    expect(rec.warnings.map((w) => w.code)).toEqual(["not_in_feed"])
  })
  it("plans a new variant as a significant update and blocks a taken SKU", () => {
    const f = sampleJson()
    f.products[0].variants[1] = {
      ...f.products[0].variants[1],
      external_id: "DS-1001-BLU2",
      sku: "DS-1001-BLU2",
    }
    const st = importedState()
    st.owned.get("DS-1001")!.variants.pop()
    const rec = planProduct(
      "demo-supplier",
      validateJson(f).valid[0],
      st,
      flags
    )
    expect(rec.changes).toContainEqual({
      field: "variant",
      target: "DS-1001-BLU2",
      new: "created",
    })
    expect(rec.result).toBe("needs_confirmation")
    st.skus.set("DS-1001-BLU2", {
      variant_id: "var_other",
      product_id: "prod_other",
    })
    expect(
      planProduct("demo-supplier", validateJson(f).valid[0], st, flags)
        .errors[0].code
    ).toBe("sku_taken")
  })
})

describe("report", () => {
  it("counts actions and results and exports a neutralised CSV", () => {
    const records: any[] = [
      {
        index: 0,
        external_id: "=cmd",
        action: "create",
        result: "applied",
        changes: [],
        errors: [],
        warnings: [],
      },
      {
        index: 1,
        external_id: "B",
        action: "invalid",
        result: "blocked",
        changes: [],
        errors: [{ code: "missing_field", message: "-x" }],
        warnings: [],
      },
    ]
    const counts = countRecords(records)
    expect(counts).toMatchObject({
      products: 2,
      create: 1,
      invalid: 1,
      applied: 1,
    })
    const csv = reportCsv({ records } as ImportReport)
    expect(csv).toContain("\r\n'=cmd,create,applied")
    expect(csv).not.toMatch(/\n=/)
  })
})

describe("lock errors", () => {
  it("tells contention apart from an unavailable locking service", () => {
    expect(
      isContention(
        new MedusaError(
          MedusaError.Types.CONFLICT,
          'Failed to acquire lock for key "x"'
        )
      )
    ).toBe(true)
    expect(isContention(new Error('Failed to acquire lock for key "x"'))).toBe(
      true
    )
    expect(isContention(new Error("connect ECONNREFUSED 127.0.0.1:6379"))).toBe(
      false
    )
  })
})

describe("cli arguments", () => {
  it("parses plain-word options", () => {
    expect(
      parseCliArgs([
        "f.json",
        "apply",
        "confirm-updates",
        "publish",
        "report-out=/tmp/r.json",
      ])
    ).toEqual({
      file: "f.json",
      apply: true,
      confirm_updates: true,
      publish: true,
      reportOut: "/tmp/r.json",
    })
    expect(parseCliArgs(["f.csv"]).apply).toBe(false)
    expect(() => parseCliArgs([])).toThrow(/usage/)
    expect(() => parseCliArgs(["f.csv", "--apply"])).toThrow(/unexpected/)
  })
})

describe("imagesWithAlt (AG-007-22)", () => {
  it("gives every image alt text from the title, numbered after the first", () => {
    const { imagesWithAlt } = require("../lib/apply")
    expect(imagesWithAlt(["/a.jpg", "/b.jpg"], "Mok")).toEqual([
      { url: "/a.jpg", metadata: { alt: "Mok" } },
      { url: "/b.jpg", metadata: { alt: "Mok (2)" } },
    ])
    expect(imagesWithAlt([], "Mok")).toEqual([])
  })
})
