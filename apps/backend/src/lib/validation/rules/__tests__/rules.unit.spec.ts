import { CHECKS, type CheckId } from "../../checks"
import { validInputs } from "../../__fixtures__/inputs"
import type { CheckStatus, ImageFact, ValidationInputs } from "../../types"
import { evaluateRules } from "../index"

const RULE_IDS = (Object.keys(CHECKS) as CheckId[]).filter(
  (id) => !id.startsWith("commercial.") && id !== "readiness.all_mandatory"
)

const run = (patch: Partial<ValidationInputs>) =>
  evaluateRules(validInputs(patch))
const get = (id: CheckId, patch: Partial<ValidationInputs> = {}) =>
  run(patch).find((r) => r.check_id === id)!
const statusOf = (id: CheckId, patch: Partial<ValidationInputs> = {}) =>
  get(id, patch).status

const remote = (patch: Partial<ImageFact> = {}): ImageFact => ({
  url: "https://img.example.test/a.jpg",
  kind: "remote",
  outcome: "ok",
  format: "jpeg",
  width: 1200,
  height: 1000,
  bytes: 200_000,
  checked_at: "2026-12-11T11:00:00.000Z",
  ...patch,
})
const v0 = () => validInputs()
const sv = (patch: Partial<ValidationInputs["supplier_variants"][number]>) => [
  { ...v0().supplier_variants[0], ...patch },
]

describe("evaluateRules", () => {
  it("returns each rule check exactly once, in catalogue order", () => {
    const results = run({})
    expect(results.map((r) => r.check_id)).toEqual(RULE_IDS)
    for (const r of results) {
      expect(r.stage).toBe(CHECKS[r.check_id].stage)
      expect(r.mandatory).toBe(CHECKS[r.check_id].mandatory)
      expect(r.message.length).toBeGreaterThan(0)
      expect(r.message.length).toBeLessThan(160)
    }
  })

  it("never returns commercial or readiness results", () => {
    const ids = run({}).map((r) => r.check_id as string)
    expect(ids.some((id) => id.startsWith("commercial."))).toBe(false)
    expect(ids).not.toContain("readiness.all_mandatory")
  })

  it("gives the best possible statuses for the defect-free fixture", () => {
    const warn = new Set<CheckId>(["shipping.option", "shipping.cost"])
    for (const r of run({})) {
      expect(r.status).toBe(
        warn.has(r.check_id) ? "passed_with_warnings" : "passed"
      )
    }
  })

  it("is deterministic and does not mutate its input", () => {
    const input = validInputs()
    const copy = JSON.parse(JSON.stringify(input))
    expect(evaluateRules(input)).toEqual(evaluateRules(input))
    expect(input).toEqual(copy)
  })

  it("optional checks only pass or warn", () => {
    const bad = run({
      supplier: { ...v0().supplier, health: "down" },
      supplier_variants: sv({ gtin: null, stock_state: "out_of_stock" }),
    })
    for (const r of bad.filter((x) => !x.mandatory)) {
      expect(["passed", "passed_with_warnings"]).toContain(r.status)
    }
  })
})

type Case = [string, CheckId, Partial<ValidationInputs>, CheckStatus]

const cases: Case[] = [
  // data
  [
    "quarantined",
    "data.not_quarantined",
    { link: { ...v0().link, quarantine: ["bad"] } },
    "failed",
  ],
  [
    "not quarantined (empty list)",
    "data.not_quarantined",
    { link: { ...v0().link, quarantine: [] } },
    "passed",
  ],
  ["quality ok", "data.quality_score", {}, "passed"],
  ["quality exactly 40", "data.quality_score", { quality_score: 40 }, "passed"],
  ["quality 39", "data.quality_score", { quality_score: 39 }, "failed"],
  ["quality missing", "data.quality_score", { quality_score: null }, "blocked"],
  ["research clear", "data.research_clear", {}, "passed"],
  [
    "research disqualified",
    "data.research_clear",
    { research: { score_id: "s", disqualifiers: ["no_cost"] } },
    "failed",
  ],
  ["research missing", "data.research_clear", { research: null }, "blocked"],
  // supplier
  ["supplier active", "supplier.active", {}, "passed"],
  [
    "supplier paused",
    "supplier.active",
    { supplier: { ...v0().supplier, status: "paused" } },
    "failed",
  ],
  [
    "supplier disabled",
    "supplier.active",
    { supplier: { ...v0().supplier, status: "disabled" } },
    "failed",
  ],
  [
    "supplier status empty",
    "supplier.active",
    { supplier: { ...v0().supplier, status: "" } },
    "blocked",
  ],
  ["runs ok", "supplier.recent_runs", {}, "passed"],
  [
    "last 5 runs failed",
    "supplier.recent_runs",
    { supplier: { ...v0().supplier, runs: Array(5).fill("failed") } },
    "failed",
  ],
  [
    "4 failed then success",
    "supplier.recent_runs",
    {
      supplier: {
        ...v0().supplier,
        runs: ["failed", "failed", "failed", "failed", "succeeded"],
      },
    },
    "passed",
  ],
  [
    "5 failed newest, older success",
    "supplier.recent_runs",
    {
      supplier: {
        ...v0().supplier,
        runs: [...Array(5).fill("failed"), "succeeded"],
      },
    },
    "failed",
  ],
  [
    "no finished run",
    "supplier.recent_runs",
    { supplier: { ...v0().supplier, runs: [] } },
    "blocked",
  ],
  ["provenance ok", "supplier.provenance", {}, "passed"],
  [
    "no content hash",
    "supplier.provenance",
    { link: { ...v0().link, content_hash: null } },
    "blocked",
  ],
  [
    "no last run",
    "supplier.provenance",
    { link: { ...v0().link, last_run_id: null } },
    "blocked",
  ],
  [
    "no stock time",
    "supplier.provenance",
    { supplier_variants: sv({ stock_observed_at: null }) },
    "blocked",
  ],
  [
    "no cost time",
    "supplier.provenance",
    { supplier_variants: sv({ cost_observed_at: null }) },
    "blocked",
  ],
  [
    "health degraded warns",
    "supplier.health",
    { supplier: { ...v0().supplier, health: "degraded" } },
    "passed_with_warnings",
  ],
  ["health healthy", "supplier.health", {}, "passed"],
  // identity
  ["mapped", "identity.variants_mapped", {}, "passed"],
  [
    "supplier variant unmapped",
    "identity.variants_mapped",
    { supplier_variants: sv({ variant_id: null }) },
    "failed",
  ],
  [
    "maps to unknown variant",
    "identity.variants_mapped",
    { supplier_variants: sv({ variant_id: "other" }) },
    "failed",
  ],
  [
    "medusa variant unmapped",
    "identity.variants_mapped",
    {
      variants: [
        ...v0().variants,
        {
          id: "variant_2",
          sku: "SYN-2",
          manage_inventory: true,
          allow_backorder: false,
          options: { Farbe: "Rot" },
          shown_options: {
            "de-DE": { Farbe: "Rot" },
            "nl-NL": { Kleur: "Rood" },
          },
        },
      ],
    },
    "failed",
  ],
  [
    "two supplier variants, one medusa variant",
    "identity.variants_mapped",
    {
      supplier_variants: [
        ...v0().supplier_variants,
        { ...v0().supplier_variants[0], external_variant_id: "ext_2" },
      ],
    },
    "failed",
  ],
  [
    "no supplier variants",
    "identity.variants_mapped",
    { supplier_variants: [] },
    "blocked",
  ],
  ["sku ok", "identity.sku", {}, "passed"],
  [
    "sku bad characters",
    "identity.sku",
    { variants: [{ ...v0().variants[0], sku: "bad sku!" }] },
    "failed",
  ],
  [
    "sku null",
    "identity.sku",
    { variants: [{ ...v0().variants[0], sku: null }] },
    "failed",
  ],
  [
    "sku duplicate (case-insensitive)",
    "identity.sku",
    {
      variants: [
        { ...v0().variants[0], sku: "A-1" },
        {
          ...v0().variants[0],
          id: "variant_2",
          sku: "a-1",
          options: { Farbe: "Rot" },
        },
      ],
    },
    "failed",
  ],
  ["no variants for sku", "identity.sku", { variants: [] }, "blocked"],
  ["gtin ok", "identity.gtin_valid", {}, "passed"],
  [
    "gtin absent is fine",
    "identity.gtin_valid",
    { supplier_variants: sv({ gtin: null }) },
    "passed",
  ],
  [
    "gtin bad check digit",
    "identity.gtin_valid",
    { supplier_variants: sv({ gtin: "4006381333932" }) },
    "failed",
  ],
  [
    "gtin wrong length",
    "identity.gtin_valid",
    { supplier_variants: sv({ gtin: "12345" }) },
    "failed",
  ],
  [
    "no supplier variants for gtin",
    "identity.gtin_valid",
    { supplier_variants: [] },
    "blocked",
  ],
  ["no open match", "identity.no_open_match", {}, "passed"],
  [
    "open match",
    "identity.no_open_match",
    { open_match_ids: ["m1"] },
    "failed",
  ],
  ["gtin present", "identity.gtin_present", {}, "passed"],
  [
    "gtin missing warns",
    "identity.gtin_present",
    { supplier_variants: sv({ gtin: null }) },
    "passed_with_warnings",
  ],
  // content
  ["locales complete", "content.locales_complete", {}, "passed"],
  [
    "nl description blank",
    "content.locales_complete",
    {
      content: {
        ...v0().content,
        "nl-NL": { title: "Mok", description: "   " },
      },
    },
    "failed",
  ],
  [
    "de title null",
    "content.locales_complete",
    {
      content: { ...v0().content, "de-DE": { title: null, description: "x" } },
    },
    "failed",
  ],
  [
    "nl row missing",
    "content.locales_complete",
    { content: { ...v0().content, "nl-NL": null } },
    "blocked",
  ],
  ["options ok", "content.variant_options", {}, "passed"],
  [
    "options: no options, single variant is blocked",
    "content.variant_options",
    { variants: [{ ...v0().variants[0], options: {} }] },
    "blocked",
  ],
  [
    "options: blank value",
    "content.variant_options",
    { variants: [{ ...v0().variants[0], options: { Farbe: " " } }] },
    "failed",
  ],
  [
    "options: different titles",
    "content.variant_options",
    {
      variants: [
        v0().variants[0],
        {
          ...v0().variants[0],
          id: "v2",
          sku: "B-2",
          options: { Groesse: "L" },
        },
      ],
    },
    "failed",
  ],
  [
    "options: duplicate combination",
    "content.variant_options",
    {
      variants: [
        v0().variants[0],
        {
          ...v0().variants[0],
          id: "v2",
          sku: "B-2",
          options: { Farbe: "blau" },
        },
      ],
    },
    "failed",
  ],
  [
    "options: unique combination",
    "content.variant_options",
    {
      variants: [
        v0().variants[0],
        {
          ...v0().variants[0],
          id: "v2",
          sku: "B-2",
          options: { Farbe: "Rot" },
          shown_options: {
            "de-DE": { Farbe: "Rot" },
            "nl-NL": { Farbe: "Rot" },
          },
        },
      ],
    },
    "passed",
  ],
  [
    "options: no variants",
    "content.variant_options",
    { variants: [] },
    "blocked",
  ],
  ["clean text", "content.clean_text", {}, "passed"],
  [
    "html in title",
    "content.clean_text",
    {
      content: {
        ...v0().content,
        "de-DE": { title: "<b>Tasse</b>", description: "ok" },
      },
    },
    "failed",
  ],
  [
    "clean text, row missing",
    "content.clean_text",
    { content: { ...v0().content, "nl-NL": null } },
    "blocked",
  ],
  ["claims none", "content.claims", {}, "passed"],
  [
    "claim found",
    "content.claims",
    {
      content: {
        ...v0().content,
        "de-DE": { title: "Tasse", description: "Zertifizierte Qualität." },
      },
    },
    "requires_owner_approval",
  ],
  [
    "claims, row missing",
    "content.claims",
    { content: { ...v0().content, "nl-NL": null } },
    "blocked",
  ],
  // images
  ["local demo image", "images.valid", {}, "passed"],
  ["no images", "images.valid", { images: [] }, "blocked"],
  ["remote ok", "images.valid", { images: [remote()] }, "passed"],
  [
    "remote not_checked",
    "images.valid",
    { images: [remote({ outcome: "not_checked" })] },
    "blocked",
  ],
  [
    "remote host_not_allowed",
    "images.valid",
    { images: [remote({ outcome: "host_not_allowed" })] },
    "blocked",
  ],
  [
    "remote unreachable",
    "images.valid",
    { images: [remote({ outcome: "unreachable" })] },
    "blocked",
  ],
  [
    "remote unsafe",
    "images.valid",
    { images: [remote({ outcome: "unsafe" })] },
    "failed",
  ],
  [
    "remote too_large",
    "images.valid",
    { images: [remote({ outcome: "too_large" })] },
    "failed",
  ],
  [
    "remote bad_format",
    "images.valid",
    { images: [remote({ outcome: "bad_format" })] },
    "failed",
  ],
  [
    "remote svg is not allowed",
    "images.valid",
    { images: [remote({ format: "svg" })] },
    "failed",
  ],
  [
    "remote ok but over 5 MiB",
    "images.valid",
    { images: [remote({ bytes: 5 * 1024 * 1024 + 1 })] },
    "failed",
  ],
  [
    "remote exactly 5 MiB",
    "images.valid",
    { images: [remote({ bytes: 5 * 1024 * 1024 })] },
    "passed",
  ],
  [
    "remote unknown dimensions",
    "images.valid",
    { images: [remote({ width: null })] },
    "blocked",
  ],
  [
    "remote unknown format",
    "images.valid",
    { images: [remote({ format: null })] },
    "blocked",
  ],
  [
    "shortest side 299",
    "images.valid",
    { images: [remote({ width: 299, height: 2000 })] },
    "failed",
  ],
  [
    "shortest side 300 warns",
    "images.valid",
    { images: [remote({ width: 300, height: 2000 })] },
    "passed_with_warnings",
  ],
  [
    "shortest side 799 warns",
    "images.valid",
    { images: [remote({ width: 799, height: 900 })] },
    "passed_with_warnings",
  ],
  [
    "shortest side 800",
    "images.valid",
    { images: [remote({ width: 800, height: 900 })] },
    "passed",
  ],
  [
    "longest side 6001",
    "images.valid",
    { images: [remote({ width: 6001, height: 1000 })] },
    "failed",
  ],
  [
    "longest side 6000",
    "images.valid",
    { images: [remote({ width: 6000, height: 1000 })] },
    "passed",
  ],
  [
    "worst image decides",
    "images.valid",
    {
      images: [
        remote(),
        remote({ url: "https://img.example.test/b.jpg", outcome: "unsafe" }),
        remote({
          url: "https://img.example.test/c.jpg",
          outcome: "not_checked",
        }),
      ],
    },
    "failed",
  ],
  // market
  ["prices ok", "market.prices", {}, "passed"],
  [
    "price missing for DE",
    "market.prices",
    { prices: v0().prices.filter((p) => p.market === "nl") },
    "blocked",
  ],
  [
    "price zero",
    "market.prices",
    {
      prices: v0().prices.map((p) =>
        p.market === "de"
          ? { ...p, price: { currency: "EUR", amount_minor: "0" } }
          : p
      ),
    },
    "failed",
  ],
  [
    "price negative",
    "market.prices",
    {
      prices: v0().prices.map((p) => ({
        ...p,
        price: { currency: "EUR", amount_minor: "-5" },
      })),
    },
    "failed",
  ],
  [
    "price not EUR",
    "market.prices",
    {
      prices: v0().prices.map((p) => ({
        ...p,
        price: { ...p.price, currency: "USD" },
      })),
    },
    "failed",
  ],
  [
    "price not an integer",
    "market.prices",
    {
      prices: v0().prices.map((p) => ({
        ...p,
        price: { ...p.price, amount_minor: "12.5" },
      })),
    },
    "failed",
  ],
  ["no variants to price", "market.prices", { variants: [] }, "blocked"],
  ["category present", "market.category", {}, "passed"],
  ["no category", "market.category", { category_ids: [] }, "failed"],
  // inventory
  ["stock tracked", "inventory.managed", {}, "passed"],
  [
    "stock not tracked",
    "inventory.managed",
    { variants: [{ ...v0().variants[0], manage_inventory: false }] },
    "failed",
  ],
  [
    "backorders allowed",
    "inventory.managed",
    { variants: [{ ...v0().variants[0], allow_backorder: true }] },
    "failed",
  ],
  [
    "same Dutch option text for two variants",
    "content.variant_options",
    {
      variants: [
        v0().variants[0],
        {
          ...v0().variants[0],
          id: "variant_2",
          options: { Farbe: "Weiß" },
          shown_options: {
            "de-DE": { Farbe: "Weiß" },
            "nl-NL": { Kleur: "Blauw" },
          },
        },
      ],
    },
    "failed",
  ],
  [
    "different option text in both languages",
    "content.variant_options",
    {
      variants: [
        v0().variants[0],
        {
          ...v0().variants[0],
          id: "variant_2",
          options: { Farbe: "Weiß" },
          shown_options: {
            "de-DE": { Farbe: "Weiß" },
            "nl-NL": { Kleur: "Wit" },
          },
        },
      ],
    },
    "passed",
  ],
  [
    "untranslated subtitle",
    "content.locales_complete",
    { untranslated: [{ locale: "nl-NL", field: "subtitle" }] },
    "blocked",
  ],
  [
    "untranslated option title next to an untranslated value",
    "content.locales_complete",
    {
      untranslated: [
        { locale: "nl-NL", field: "option.opt_1.value.1" },
        { locale: "nl-NL", field: "option.opt_1.title" },
      ],
    },
    "blocked",
  ],
  [
    "untranslated option value and variant title",
    "content.locales_complete",
    {
      untranslated: [
        { locale: "nl-NL", field: "option.opt_1.value.1" },
        { locale: "nl-NL", field: "variant.variant_1.title" },
      ],
    },
    "passed_with_warnings",
  ],
  [
    "no variants for inventory",
    "inventory.managed",
    { variants: [] },
    "blocked",
  ],
  ["available", "inventory.available", {}, "passed"],
  [
    "available: one of two in stock",
    "inventory.available",
    {
      supplier_variants: [
        ...sv({}),
        ...sv({ external_variant_id: "ext_2", stock_state: "out_of_stock" }),
      ],
    },
    "passed",
  ],
  [
    "available: stale flag",
    "inventory.available",
    { supplier_variants: sv({ stock_stale: true }) },
    "blocked",
  ],
  [
    "available: stale flag unknown",
    "inventory.available",
    { supplier_variants: sv({ stock_stale: null }) },
    "blocked",
  ],
  [
    "available: observed too long ago",
    "inventory.available",
    {
      supplier_variants: sv({ stock_observed_at: "2026-12-09T12:00:00.000Z" }),
    },
    "blocked",
  ],
  [
    "available: observed in the future",
    "inventory.available",
    {
      supplier_variants: sv({ stock_observed_at: "2026-12-11T13:00:00.000Z" }),
    },
    "blocked",
  ],
  [
    "available: unknown state",
    "inventory.available",
    { supplier_variants: sv({ stock_state: "unknown" }) },
    "blocked",
  ],
  [
    "available: no observation",
    "inventory.available",
    { supplier_variants: sv({ stock_observed_at: null }) },
    "blocked",
  ],
  [
    "available: fresh but out of stock",
    "inventory.available",
    { supplier_variants: sv({ stock_state: "out_of_stock" }) },
    "failed",
  ],
  [
    "available: fresh but discontinued",
    "inventory.available",
    { supplier_variants: sv({ stock_state: "discontinued" }) },
    "failed",
  ],
  [
    "available: fresh unavailable mixed with stale",
    "inventory.available",
    {
      supplier_variants: [
        ...sv({ stock_state: "out_of_stock" }),
        ...sv({ external_variant_id: "ext_2", stock_stale: true }),
      ],
    },
    "blocked",
  ],
  [
    "available: no supplier variants",
    "inventory.available",
    { supplier_variants: [] },
    "blocked",
  ],
  ["all variants in stock", "inventory.all_variants", {}, "passed"],
  [
    "some variants not in stock warns",
    "inventory.all_variants",
    {
      supplier_variants: [
        ...sv({}),
        ...sv({ external_variant_id: "ext_2", stock_state: "out_of_stock" }),
      ],
    },
    "passed_with_warnings",
  ],
  // shipping
  ["demo option warns", "shipping.option", {}, "passed_with_warnings"],
  [
    "real option passes",
    "shipping.option",
    {
      shipping_options: [
        { market: "nl", id: "a", is_demo: false },
        { market: "de", id: "b", is_demo: false },
      ],
    },
    "passed",
  ],
  [
    "real option next to demo passes",
    "shipping.option",
    {
      shipping_options: [
        { market: "nl", id: "a", is_demo: false },
        { market: "nl", id: "c", is_demo: true },
        { market: "de", id: "b", is_demo: false },
      ],
    },
    "passed",
  ],
  [
    "option missing for DE",
    "shipping.option",
    { shipping_options: [{ market: "nl", id: "a", is_demo: false }] },
    "blocked",
  ],
  ["cost entered warns", "shipping.cost", {}, "passed_with_warnings"],
  [
    "cost entered as zero",
    "shipping.cost",
    {
      cost_inputs: v0().cost_inputs.map((c) =>
        c.kind === "shipping_cost_minor" ? { ...c, value: "0" } : c
      ),
    },
    "passed_with_warnings",
  ],
  [
    "cost missing for DE",
    "shipping.cost",
    {
      cost_inputs: v0().cost_inputs.filter(
        (c) => !(c.kind === "shipping_cost_minor" && c.market === "de")
      ),
    },
    "blocked",
  ],
  [
    "cost for another link does not count",
    "shipping.cost",
    {
      cost_inputs: v0().cost_inputs.map((c) =>
        c.kind === "shipping_cost_minor" ? { ...c, link_id: "splink_2" } : c
      ),
    },
    "blocked",
  ],
  [
    "cost negative",
    "shipping.cost",
    {
      cost_inputs: v0().cost_inputs.map((c) =>
        c.kind === "shipping_cost_minor" && c.market === "nl"
          ? { ...c, value: "-1" }
          : c
      ),
    },
    "failed",
  ],
  ["no cost inputs", "shipping.cost", { cost_inputs: [] }, "blocked"],
  // presentation
  ["local images shown", "presentation.images", {}, "passed"],
  [
    "remote host allowed",
    "presentation.images",
    { images: [remote()], storefront_image_hosts: ["IMG.example.test"] },
    "passed",
  ],
  [
    "remote host not allowed",
    "presentation.images",
    { images: [remote()], storefront_image_hosts: ["other.example.test"] },
    "blocked",
  ],
  [
    "remote url invalid",
    "presentation.images",
    { images: [remote({ url: "not a url" })], storefront_image_hosts: ["x"] },
    "blocked",
  ],
  [
    "remote image without an extension the storefront shows",
    "presentation.images",
    {
      images: [remote({ url: "https://img.example.test/a" })],
      storefront_image_hosts: ["img.example.test"],
    },
    "blocked",
  ],
  ["no images to present", "presentation.images", { images: [] }, "blocked"],
  ["locales have rows", "presentation.locales", {}, "passed"],
  [
    "locale row missing",
    "presentation.locales",
    { content: { ...v0().content, "de-DE": null } },
    "blocked",
  ],
]

for (const kind of ["safety", "legal", "ip"] as const) {
  const id = `legal.${kind}` as CheckId
  const rest = v0().attestations.filter((a) => a.kind !== kind)
  const mine = v0().attestations.find((a) => a.kind === kind)!
  cases.push(
    [`${kind} confirmed`, id, {}, "passed"],
    [`${kind} missing`, id, { attestations: rest }, "blocked"],
    [
      `${kind} rejected`,
      id,
      { attestations: [...rest, { ...mine, decision: "rejected" }] },
      "failed",
    ]
  )
}

const demo = (patch: Partial<ImageFact>): ImageFact => ({
  ...v0().images[0],
  ...patch,
})
const ship = (id: string, value: string, entered_at: string) => ({
  id,
  link_id: "splink_1",
  market: "nl" as const,
  kind: "shipping_cost_minor" as const,
  value,
  entered_by: "user_1",
  entered_at,
})
const noShipNl = () =>
  v0().cost_inputs.filter(
    (c) => !(c.kind === "shipping_cost_minor" && c.market === "nl")
  )

// Review fixes (PROMPT-006 rules review).
cases.push(
  [
    "import result failed",
    "data.not_quarantined",
    { link: { ...v0().link, last_result: "failed" } },
    "failed",
  ],
  [
    "import result blocked",
    "data.not_quarantined",
    { link: { ...v0().link, last_result: "blocked" } },
    "failed",
  ],
  [
    "import result quarantined",
    "data.not_quarantined",
    { link: { ...v0().link, last_result: "quarantined" } },
    "failed",
  ],
  [
    "import result unknown",
    "data.not_quarantined",
    { link: { ...v0().link, last_result: null } },
    "blocked",
  ],
  [
    "stock run missing",
    "supplier.provenance",
    { supplier_variants: sv({ stock_run_id: null }) },
    "blocked",
  ],
  [
    "cost run missing",
    "supplier.provenance",
    { supplier_variants: sv({ cost_run_id: null }) },
    "blocked",
  ],
  [
    "remote ok without bytes",
    "images.valid",
    { images: [remote({ bytes: null })] },
    "blocked",
  ],
  [
    "remote ok without checked_at",
    "images.valid",
    { images: [remote({ checked_at: null })] },
    "blocked",
  ],
  [
    "demo path in a folder",
    "images.valid",
    { images: [demo({ url: "/demo/a/b.svg" })] },
    "failed",
  ],
  [
    "demo path with another extension",
    "images.valid",
    { images: [demo({ url: "/demo/a.png" })] },
    "failed",
  ],
  [
    "demo path on a host",
    "images.valid",
    { images: [demo({ url: "https://evil.test/demo/a.svg" })] },
    "failed",
  ],
  [
    "demo path with traversal",
    "images.valid",
    { images: [demo({ url: "/demo/../a.svg" })] },
    "failed",
  ],
  [
    "demo image not ok",
    "images.valid",
    { images: [demo({ outcome: "not_checked" })] },
    "blocked",
  ],
  [
    "presentation: demo path in a folder",
    "presentation.images",
    { images: [demo({ url: "/demo/a/b.svg" })] },
    "failed",
  ],
  [
    "presentation: demo on a host",
    "presentation.images",
    { images: [demo({ url: "https://evil.test/demo/a.svg" })] },
    "failed",
  ],
  [
    "presentation: demo not ok",
    "presentation.images",
    { images: [demo({ outcome: "unreachable" })] },
    "blocked",
  ],
  [
    "options: one variant without options",
    "content.variant_options",
    {
      variants: [
        v0().variants[0],
        { ...v0().variants[0], id: "v2", sku: "B-2", options: {} },
      ],
    },
    "blocked",
  ],
  [
    "options: empty and a real defect",
    "content.variant_options",
    {
      variants: [
        { ...v0().variants[0], options: { Farbe: " " } },
        { ...v0().variants[0], id: "v2", sku: "B-2", options: {} },
      ],
    },
    "failed",
  ],
  // 12:00+01:00 is 11:00Z, earlier than 11:30Z although it sorts later as text.
  [
    "shipping: latest by instant, not text",
    "shipping.cost",
    {
      cost_inputs: [
        ...noShipNl(),
        ship("a", "100", "2026-12-11T12:00:00+01:00"),
        ship("b", "-1", "2026-12-11T11:30:00Z"),
      ],
    },
    "failed",
  ],
  [
    "shipping: tie breaks on id",
    "shipping.cost",
    {
      cost_inputs: [
        ...noShipNl(),
        ship("a", "-1", "2026-12-11T11:00:00Z"),
        ship("b", "100", "2026-12-11T12:00:00+01:00"),
      ],
    },
    "passed_with_warnings",
  ],
  [
    "shipping: unparsable time loses",
    "shipping.cost",
    {
      cost_inputs: [
        ...noShipNl(),
        ship("z", "-1", "garbage"),
        ship("a", "100", "2026-12-11T11:00:00Z"),
      ],
    },
    "passed_with_warnings",
  ]
)

// Second review.
for (const [result, expected] of [
  ["applied", "passed"],
  ["no_change", "passed"],
  ["needs_confirmation", "blocked"],
  ["preview", "blocked"],
  ["", "blocked"],
  ["something_new", "blocked"],
] as const)
  cases.push([
    `import result "${result}"`,
    "data.not_quarantined",
    { link: { ...v0().link, last_result: result } },
    expected,
  ])
for (const bytes of [0, -1, 1.5, NaN, Infinity])
  cases.push([
    `remote ok with ${bytes} bytes`,
    "images.valid",
    { images: [remote({ bytes })] },
    "blocked",
  ])
for (const checked_at of ["", "garbage", "2026-13-45T00:00:00Z"])
  cases.push([
    `remote ok checked at "${checked_at}"`,
    "images.valid",
    { images: [remote({ checked_at })] },
    "blocked",
  ])
cases.push([
  "remote ok with 1 byte",
  "images.valid",
  { images: [remote({ bytes: 1 })] },
  "passed",
])

describe("rules by check", () => {
  it.each(cases)("%s -> %s", (_name, id, patch, expected) => {
    expect(statusOf(id, patch)).toBe(expected)
  })

  it("covers every mandatory rule check with a pass and a missing or failing case", () => {
    const covered = new Set(cases.map((c) => c[1]))
    for (const id of RULE_IDS) expect(covered).toContain(id)
    for (const id of RULE_IDS.filter((x) => CHECKS[x].mandatory)) {
      const mine = cases.filter((c) => c[1] === id).map((c) => c[3])
      const hasPass = mine.some(
        (s) => s === "passed" || s === "passed_with_warnings"
      )
      const hasBad = mine.some(
        (s) => s !== "passed" && s !== "passed_with_warnings"
      )
      expect({ id, hasPass, hasBad }).toEqual({
        id,
        hasPass: true,
        hasBad: true,
      })
    }
  })
})

describe("attestations (stage 9)", () => {
  const att = (
    kind: "safety" | "legal" | "ip",
    decision: "confirmed" | "rejected",
    hash = "a".repeat(64)
  ) => ({
    id: `x_${kind}_${decision}`,
    kind,
    decision,
    reason_code: "r",
    catalogue_hash: hash,
    decided_by: "user_1",
    decided_at: "2026-12-11T11:00:00.000Z",
  })
  const others = (kind: string) =>
    v0().attestations.filter((a) => a.kind !== kind)
  const ids = ["legal.safety", "legal.legal", "legal.ip"] as const
  const kinds = ["safety", "legal", "ip"] as const

  it.each(kinds.map((k, n) => [k, ids[n]] as const))(
    "%s: confirmed passes with assumed evidence",
    (_k, id) => {
      const r = get(id)
      expect(r.status).toBe("passed")
      expect(r.evidence).toBe("assumed")
    }
  )
  it.each(kinds.map((k, n) => [k, ids[n]] as const))(
    "%s: rejected for the current hash fails",
    (k, id) => {
      expect(
        statusOf(id, { attestations: [...others(k), att(k, "rejected")] })
      ).toBe("failed")
    }
  )
  it.each(kinds.map((k, n) => [k, ids[n]] as const))(
    "%s: missing is blocked",
    (k, id) => {
      expect(statusOf(id, { attestations: others(k) })).toBe("blocked")
    }
  )
  it.each(kinds.map((k, n) => [k, ids[n]] as const))(
    "%s: a confirmation for an older hash is blocked",
    (k, id) => {
      const r = get(id, {
        attestations: [...others(k), att(k, "confirmed", "f".repeat(64))],
      })
      expect(r.status).toBe("blocked")
      expect(r.details.reason).toBe("attestation_outdated")
    }
  )
  it.each(kinds.map((k, n) => [k, ids[n]] as const))(
    "%s: a rejection for an older hash does not fail the current content",
    (k, id) => {
      expect(
        statusOf(id, {
          attestations: [...others(k), att(k, "rejected", "f".repeat(64))],
        })
      ).toBe("blocked")
    }
  )
  it("a confirmation for one kind does not satisfy another", () => {
    expect(
      statusOf("legal.ip", {
        attestations: [att("safety", "confirmed"), att("legal", "confirmed")],
      })
    ).toBe("blocked")
  })
  it("supplier-reported data never satisfies stage 9", () => {
    const r = get("legal.safety", { attestations: [] })
    expect(r.status).toBe("blocked")
    expect(r.evidence).not.toBe("supplier_reported")
  })
})

describe("evidence classes", () => {
  it("marks supplier stock as supplier_reported and missing evidence as unknown", () => {
    expect(get("inventory.available").evidence).toBe("supplier_reported")
    expect(get("data.quality_score", { quality_score: null }).evidence).toBe(
      "unknown"
    )
    expect(get("shipping.cost").evidence).toBe("assumed")
  })
  it("never puts matched contact details into messages or details", () => {
    const r = get("content.clean_text", {
      content: {
        ...v0().content,
        "de-DE": {
          title: "Tasse",
          description: "Mail an max@example.com oder +49 30 1234567",
        },
      },
    })
    expect(r.status).toBe("failed")
    const text = JSON.stringify(r)
    expect(text).not.toContain("max@example.com")
    expect(text).not.toContain("1234567")
  })
})

describe("several decisions per kind", () => {
  const CURRENT = v0().catalogue_hash
  const claim = {
    "de-DE": { title: "Tasse", description: "Zertifizierte Tasse." },
    "nl-NL": { title: "Mok", description: "Een mok." },
  }
  const at = (hour: number) => `2026-12-11T0${hour}:00:00.000Z`
  describe.each([
    ["safety", "legal.safety", "passed", "blocked"],
    ["legal", "legal.legal", "passed", "blocked"],
    ["ip", "legal.ip", "passed", "blocked"],
    [
      "claims",
      "content.claims",
      "passed_with_warnings",
      "requires_owner_approval",
    ],
  ] as const)("%s", (kind, id, confirmed, undecided) => {
    const row = (
      decision: "confirmed" | "rejected",
      catalogue_hash: string,
      decided_at: string
    ) => ({
      id: `${decision}_${decided_at}`,
      kind,
      decision,
      reason_code: "r",
      catalogue_hash,
      decided_by: "user_1",
      decided_at,
    })
    const status = (...attestations: ReturnType<typeof row>[]) => {
      const a = statusOf(id, { content: claim, attestations })
      const reversed = [...attestations].reverse()
      expect(statusOf(id, { content: claim, attestations: reversed })).toBe(a)
      return a
    }

    it("a later confirmation on another hash does not hide a rejection", () => {
      expect(
        status(
          row("rejected", CURRENT, at(1)),
          row("confirmed", "other", at(2))
        )
      ).toBe("failed")
    })
    it("a later rejection on another hash does not hide a confirmation", () => {
      expect(
        status(
          row("confirmed", CURRENT, at(1)),
          row("rejected", "other", at(2))
        )
      ).toBe(confirmed)
    })
    it("only other hashes: no decision", () => {
      expect(
        status(row("confirmed", "o1", at(1)), row("rejected", "o2", at(2)))
      ).toBe(undecided)
    })
    it("the latest decision on the current hash counts", () => {
      expect(
        status(
          row("rejected", CURRENT, at(1)),
          row("confirmed", CURRENT, at(2))
        )
      ).toBe(confirmed)
      expect(
        status(
          row("confirmed", CURRENT, at(1)),
          row("rejected", CURRENT, at(2))
        )
      ).toBe("failed")
    })
    it("compares instants, and a rejection wins a tie", () => {
      // 10:00+02:00 is 08:00Z, before 09:00Z.
      expect(
        status(
          row("confirmed", CURRENT, "2026-12-11T10:00:00+02:00"),
          row("rejected", CURRENT, at(9))
        )
      ).toBe("failed")
      expect(
        status(
          row("confirmed", CURRENT, at(1)),
          row("rejected", CURRENT, at(1))
        )
      ).toBe("failed")
    })
  })
})
