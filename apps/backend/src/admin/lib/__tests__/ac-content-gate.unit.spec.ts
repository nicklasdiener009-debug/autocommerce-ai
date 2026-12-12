import de from "../../i18n/json/de.json"
import en from "../../i18n/json/en.json"
import nl from "../../i18n/json/nl.json"
import { gateLines, gateReasons } from "../ac-content-gate"

const tr =
  (tree: any) =>
  (key: string, vars: Record<string, string> = {}) => {
    const v = key.split(".").reduce((a: any, k) => a?.[k], tree)
    return typeof v === "string"
      ? v.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, n) => vars[n] ?? "")
      : key
  }

describe("content gate lines", () => {
  const body = {
    code: "content_gate_failed",
    reasons: [
      { code: "weight_missing", field: "variant:v1" },
      { code: "no_images" },
      { code: "brand_new_code" },
      { code: "BAD CODE" },
      "x",
    ],
  }

  it("keeps well-formed reasons only", () => {
    expect(gateReasons(body)).toHaveLength(3)
    expect(gateReasons(null)).toEqual([])
    expect(gateReasons({ reasons: "x" })).toEqual([])
  })

  it("reads in en, nl and de, and shows an unknown code as itself", () => {
    expect(gateLines(body, tr(en))).toEqual([
      "The weight is missing (variant:v1).",
      "The product has no image.",
      "brand_new_code",
    ])
    expect(gateLines(body, tr(nl))[0]).toBe(
      "Het gewicht ontbreekt (variant:v1)."
    )
    expect(gateLines(body, tr(de))[0]).toBe("Das Gewicht fehlt (variant:v1).")
  })

  it("explains an unavailable gate", () => {
    expect(gateLines({ code: "content_gate_unavailable" }, tr(en))).toEqual([
      "The content check could not run, so publishing is refused.",
    ])
  })

  it("has a line in every language for every gate code", () => {
    const codes = require("fs")
      .readFileSync(
        require("path").join(
          __dirname,
          "../../../lib/launch/publish/content-gate.ts"
        ),
        "utf8"
      )
      .match(/code: "([a-z_]+)"|`\$\{name\}_(missing|too_short)`/g)
    expect(codes.length).toBeGreaterThan(10)
    for (const t of [en, nl, de])
      for (const c of [
        "title_missing",
        "description_too_short",
        "text_in_english",
        "supplier_boilerplate",
        "description_same_in_both_locales",
        "claim_health",
        "claim_best_price",
        "claim_discount",
        "no_images",
        "image_alt_missing",
        "no_variants",
        "price_missing",
        "weight_missing",
        "dimensions_missing",
        "gtin_invalid",
        "product_facts_unavailable",
        "text_too_long",
      ])
        expect((t as any).acControl.contentGate[c]).toBeTruthy()
  })
})
