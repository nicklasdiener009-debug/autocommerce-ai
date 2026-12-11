import type { ValidationInputs } from "../../types"
import { buildDependencies, dependencyChanges } from "../dependencies"
import {
  attestationsHash,
  canonicalJson,
  currentAttestations,
  inputHash,
} from "../hash"
import { buildInputs } from "../inputs"
import type { RawPrice, RawValidation } from "../ports"
import { attested, price, translate, validRaw } from "./fakes"

const FIXED = attested(validRaw())
/** Attestations stay the same rows while the content around them changes. */
const build = (change: (r: RawValidation) => void = () => undefined) => {
  const raw = validRaw({ attestations: FIXED })
  change(raw)
  return buildInputs(raw, [])
}
const base = build()
const hashes = (i: ValidationInputs) => ({
  catalogue: i.catalogue_hash !== base.catalogue_hash,
  price: i.price_hash !== base.price_hash,
  input: inputHash(i) !== inputHash(base),
})
const later = (d: string | Date) => new Date(new Date(d).getTime() + 60_000)

describe("canonicalJson", () => {
  it("sorts keys at every level and keeps list order", () => {
    expect(canonicalJson({ b: [{ d: 1, c: null }], a: undefined })).toBe(
      '{"b":[{"c":null,"d":1}]}'
    )
    expect(canonicalJson([2, 1])).toBe("[2,1]")
  })
})

describe("decisions per content version", () => {
  const row = (
    id: string,
    decision: "confirmed" | "rejected",
    catalogue_hash: string,
    minute: number
  ) => ({
    ...FIXED[0],
    id,
    decision,
    catalogue_hash,
    decided_at: new Date(Date.UTC(2026, 11, 11, 10, minute)).toISOString(),
  })
  const rejected = row("vatt_1", "rejected", "now", 1)
  const other = row("vatt_2", "confirmed", "old", 2)

  it("keeps a rejection of the current content when other content is confirmed later", () => {
    // Storage returning the latest row per kind and hash.
    expect(currentAttestations([rejected, other], "now")).toEqual([rejected])
    expect(currentAttestations([other, rejected], "now")).toEqual([rejected])
    expect(attestationsHash([rejected, other], "now")).toBe(
      attestationsHash([rejected], "now")
    )
    // Storage returning the latest row per kind: no decision, never a pass.
    expect(currentAttestations([other], "now")).toEqual([])
    expect(attestationsHash([other], "now")).not.toBe(
      attestationsHash([rejected], "now")
    )
  })
  it("takes the latest row per kind, and the highest ID at the same time", () => {
    const confirmed = row("vatt_3", "confirmed", "now", 3)
    const tie = row("vatt_4", "rejected", "now", 3)
    expect(currentAttestations([confirmed, rejected], "now")).toEqual([
      confirmed,
    ])
    expect(currentAttestations([tie, confirmed], "now")).toEqual([tie])
  })
})

describe("hashes", () => {
  it("do not depend on row order", () => {
    const translateAll = (r: RawValidation) => {
      translate(r, "nl-NL", "optval_1", { value: "Blauw" })
      translate(r, "nl-NL", "optval_2", { value: "Wit" })
    }
    const before = build(translateAll)
    const i = build((r) => {
      translateAll(r)
      const p = r.product!
      p.variants.reverse()
      p.image_urls.reverse()
      p.categories.reverse()
      p.options.reverse()
      p.options[0].values.reverse()
      for (const k of [
        "supplier_variants",
        "offers",
        "runs",
        "regions",
        "price_preferences",
        "shipping_options",
        "cost_inputs",
        "attestations",
        "translations",
      ] as const)
        r[k] = [...r[k]].reverse() as never
    })
    expect(i.catalogue_hash).toBe(before.catalogue_hash)
    expect(i.price_hash).toBe(before.price_hash)
    expect(inputHash(i)).toBe(inputHash(before))
  })

  it.each<[string, (r: RawValidation) => void]>([
    ["German title", (r) => (r.product!.title = "Andere Tasse")],
    ["German description", (r) => (r.product!.description = "Neu.")],
    [
      "Dutch title",
      (r) => translate(r, "nl-NL", "prod_1", { title: "Andere mok" }),
    ],
    [
      "Dutch description",
      (r) => translate(r, "nl-NL", "prod_1", { description: "Nieuw." }),
    ],
    ["missing translation", (r) => (r.translations = [])],
    [
      "German translation row",
      (r) => translate(r, "de-DE", "prod_1", { title: "Andere Tasse" }),
    ],
    ["subtitle", (r) => (r.product!.subtitle = "Neu")],
    [
      "Dutch subtitle",
      (r) => translate(r, "nl-NL", "prod_1", { subtitle: "Nieuw" }),
    ],
    [
      "Dutch option title",
      (r) => translate(r, "nl-NL", "opt_1", { title: "Tint" }),
    ],
    [
      "Dutch option value",
      (r) => translate(r, "nl-NL", "optval_1", { value: "Azuur" }),
    ],
    ["variant title", (r) => (r.product!.variants[0].title = "Dunkelblau")],
    [
      "Dutch variant title",
      (r) => translate(r, "nl-NL", "variant_1", { title: "Azuur" }),
    ],
    ["image", (r) => r.product!.image_urls.push("/demo/socks.svg")],
    ["thumbnail", (r) => (r.product!.thumbnail = "/demo/poster.svg")],
    [
      "thumbnail swapped with a gallery image",
      (r) => (r.product!.thumbnail = "/demo/cap.svg"),
    ],
    [
      "variant thumbnail",
      (r) => (r.product!.variants[0].thumbnail = "/demo/cap.svg"),
    ],
    [
      "deactivated category",
      (r) => (r.product!.categories[0].is_active = false),
    ],
    ["option title", (r) => (r.product!.options[0].title = "Color")],
    [
      "option value",
      (r) =>
        r.product!.options[0].values.push({ id: "optval_3", value: "Rot" }),
    ],
    [
      "variant option value",
      (r) => (r.product!.variants[0].options[0].value = "Rot"),
    ],
    ["sku", (r) => (r.product!.variants[0].sku = "SYN-NEW")],
    ["category", (r) => r.product!.categories.pop()],
  ])("%s changes the catalogue hash, not the price hash", (_n, change) => {
    expect(hashes(build(change))).toEqual({
      catalogue: true,
      price: false,
      input: true,
    })
  })

  it.each<[string, (r: RawValidation) => void]>([
    [
      "base text behind a German row",
      (r) => {
        translate(r, "de-DE", "prod_1", { title: "Blaue Tasse" })
        r.product!.title = "Nicht sichtbar"
      },
    ],
    [
      "blank translation",
      (r) => translate(r, "de-DE", "prod_1", { subtitle: " " }),
    ],
    [
      "row in another locale",
      (r) => translate(r, "fr-FR", "prod_1", { title: "Tasse" }),
    ],
  ])("%s changes nothing, because no customer sees it", (_n, change) => {
    expect(hashes(build(change))).toEqual({
      catalogue: false,
      price: false,
      input: false,
    })
  })

  it("change when another price is added, edited or activated", () => {
    const hashWith = (p: Partial<RawPrice> | null) =>
      build((r) => {
        if (p) r.product!.variants[0].prices = [price(48.4), price(30, p)]
      }).price_hash
    const list = (status: string, ends_at: string | null = null) => ({
      price_list_id: "plist_1",
      price_list: {
        status,
        starts_at: null,
        ends_at,
        rules_count: 0,
        rules: [],
      },
    })
    const all = [
      hashWith(null),
      hashWith(list("draft")),
      hashWith(list("active")),
      hashWith(list("draft", "2027-01-01T00:00:00.000Z")),
      hashWith({ min_quantity: 5 }),
      hashWith({ min_quantity: 6 }),
    ]
    expect(new Set(all).size).toBe(all.length)
  })

  it.each<[string, (r: RawValidation) => void]>([
    ["amount", (r) => (r.product!.variants[0].prices = [price(50)])],
    ["missing price", (r) => (r.product!.variants[0].prices = [])],
    ["VAT basis", (r) => (r.price_preferences = [])],
  ])("%s changes the price hash, not the catalogue hash", (_n, change) => {
    expect(hashes(build(change))).toEqual({
      catalogue: false,
      price: true,
      input: true,
    })
  })

  it.each<[string, (r: RawValidation) => void]>([
    ["stock state", (r) => (r.offers[0].stock_state = "out_of_stock")],
    ["cost", (r) => (r.offers[0].cost_amount_minor = "1501")],
    ["cost status", (r) => (r.offers[0].cost_status = "stale")],
    ["lost observation", (r) => (r.offers[0].stock_observed_at = null)],
    ["run ID", (r) => (r.offers[0].cost_run_id = null)],
    ["quarantine", (r) => (r.link.quarantine = ["schema_invalid"])],
    ["last result", (r) => (r.link.last_result = "failed")],
    ["quality score", (r) => (r.quality!.score = 10)],
    ["supplier status", (r) => (r.supplier!.status = "paused")],
    ["research", (r) => (r.score!.disqualifiers = [{ code: "no_cost" }])],
    ["open match", (r) => r.open_match_ids.push("smatch_1")],
    ["pending alert", (r) => r.pending_cost_alert_ids.push("spalert_1")],
    ["entered cost", (r) => (r.cost_inputs[0].value = "501")],
    ["attestation", (r) => r.attestations.pop()],
    ["shipping option", (r) => r.shipping_options.pop()],
    ["image host", (r) => r.image_hosts.push("img.example.test")],
    ["GTIN", (r) => (r.supplier_variants[0].gtin = null)],
    [
      "inventory flag",
      (r) => (r.product!.variants[0].manage_inventory = false),
    ],
  ])("%s changes only the input hash", (_n, change) => {
    const fresh = structuredClone
    expect(
      hashes(
        build((r) => {
          r.cost_inputs = fresh(r.cost_inputs)
          r.attestations = fresh(r.attestations)
          change(r)
        })
      )
    ).toEqual({ catalogue: false, price: false, input: true })
  })

  it("ignores the clock, observation times and image check times", () => {
    const image = {
      url: "/demo/mug.svg",
      kind: "local_demo" as const,
      outcome: "ok" as const,
      format: "svg" as const,
      width: null,
      height: null,
      bytes: null,
    }
    const at = (checked_at: string, move: boolean) => {
      const raw = validRaw({ attestations: FIXED })
      if (move) {
        raw.now = later(raw.now)
        for (const o of raw.offers) {
          o.stock_observed_at = later(o.stock_observed_at!)
          o.cost_observed_at = later(o.cost_observed_at!)
        }
      }
      return inputHash(buildInputs(raw, [{ ...image, checked_at }]))
    }
    expect(at("2026-12-11T11:00:00.000Z", false)).toBe(
      at("2026-12-11T11:30:00.000Z", true)
    )
  })
})

describe("a supplier sync during a run", () => {
  it("changes nothing for an unchanged product", () => {
    const i = build((r) => {
      r.link.last_run_id = "run_9"
      r.link.last_result = "no_change"
      for (const o of r.offers) {
        o.stock_run_id = "run_9"
        o.cost_run_id = "run_9"
        o.stock_observed_at = later(o.stock_observed_at!)
      }
      r.runs.unshift({
        id: "run_9",
        status: "failed",
        finished_at: later(r.runs[0].finished_at!),
      })
    })
    expect(hashes(i)).toEqual({ catalogue: false, price: false, input: false })
  })
  it("counts when the recent runs now fail the check", () => {
    const i = build((r) => {
      r.runs = [1, 2, 3, 4, 5].map((n) => ({
        id: `run_f${n}`,
        status: "failed",
        finished_at: later(r.now),
      }))
    })
    expect(hashes(i).input).toBe(true)
  })
})

describe("dependencies", () => {
  const changes = (change: (r: RawValidation) => void) =>
    dependencyChanges(
      buildDependencies(base),
      buildDependencies(
        build((r) => {
          r.cost_inputs = structuredClone(r.cost_inputs)
          r.attestations = structuredClone(r.attestations)
          change(r)
        })
      )
    )

  it("describe the inputs", () => {
    expect(buildDependencies(base)).toMatchObject({
      rule_version: "validation-v1",
      link_content_hash: "c1",
      research_disqualified: false,
      cost_threshold_bp: 1000,
      sellable: { ext_1: true, ext_2: true },
      costs: {
        ext_1: { currency: "EUR", amount_minor: "1500", includes_vat: false },
      },
    })
  })

  it.each<[string, (r: RawValidation) => void, string[]]>([
    ["nothing", () => undefined, []],
    ["title", (r) => (r.product!.title = "Neu"), ["catalogue_changed"]],
    [
      "price",
      (r) => (r.product!.variants[0].prices = [price(50)]),
      ["prices_changed"],
    ],
    [
      "supplier content",
      (r) => (r.link.content_hash = "c2"),
      ["supplier_content_changed"],
    ],
    [
      "entered cost",
      (r) => (r.cost_inputs[0].value = "1"),
      ["entered_costs_changed"],
    ],
    ["same cost entered again", (r) => (r.cost_inputs[0].id = "vcost_new"), []],
    [
      "rejection",
      (r) => (r.attestations[0].decision = "rejected"),
      ["attestations_changed"],
    ],
    [
      "disqualifier",
      (r) => (r.score!.disqualifiers = [{ code: "no_cost" }]),
      ["research_changed"],
    ],
    [
      "untracked stock",
      (r) => (r.product!.variants[0].manage_inventory = false),
      ["setup_changed"],
    ],
    [
      "backorders",
      (r) => (r.product!.variants[0].allow_backorder = true),
      ["setup_changed"],
    ],
    [
      "supplier variants swapped",
      (r) => {
        r.supplier_variants[0].variant_id = "variant_2"
        r.supplier_variants[1].variant_id = "variant_1"
      },
      ["setup_changed"],
    ],
    [
      "paused supplier",
      (r) => (r.supplier!.status = "paused"),
      ["supplier_inactive"],
    ],
    ["deleted supplier", (r) => (r.supplier = null), ["supplier_inactive"]],
    [
      "quarantine",
      (r) => (r.link.quarantine = ["schema_invalid"]),
      ["quarantined"],
    ],
    [
      "quarantined import",
      (r) => (r.link.last_result = "quarantined"),
      ["quarantined"],
    ],
    ["lost score", (r) => (r.score = null), ["research_changed"]],
    [
      "threshold",
      (r) => (r.supplier!.price_alert_threshold_bp = 500),
      ["cost_threshold_changed"],
    ],
    [
      "sold out",
      (r) => (r.offers[0].stock_state = "out_of_stock"),
      ["sellability_changed"],
    ],
    [
      "new supplier variant",
      (r) =>
        r.supplier_variants.push({
          ...r.supplier_variants[0],
          external_variant_id: "ext_3",
        }),
      ["setup_changed", "sellability_changed"],
    ],
    // Threshold 1000 bp of 1500 is 150.
    ["cost at +10 %", (r) => (r.offers[0].cost_amount_minor = "1650"), []],
    ["cost at -10 %", (r) => (r.offers[0].cost_amount_minor = "1350"), []],
    [
      "cost above +10 %",
      (r) => (r.offers[0].cost_amount_minor = "1651"),
      ["supplier_cost_changed"],
    ],
    [
      "cost below -10 %",
      (r) => (r.offers[0].cost_amount_minor = "1349"),
      ["supplier_cost_changed"],
    ],
    [
      "cost gone",
      (r) => (r.offers[0].cost_amount_minor = null),
      ["supplier_cost_changed"],
    ],
    [
      "currency",
      (r) => (r.offers[0].cost_currency = "USD"),
      ["supplier_cost_changed"],
    ],
    [
      "cost VAT basis",
      (r) => (r.offers[0].cost_includes_vat = true),
      ["supplier_cost_changed"],
    ],
    [
      "pending alert, age and stale mark",
      (r) => {
        r.pending_cost_alert_ids = ["spalert_1"]
        r.now = later(r.now)
        r.offers[0].stock_stale = true
      },
      [],
    ],
  ])("%s", (_n, change, expected) => {
    expect(changes(change)).toEqual(expected)
  })

  it("notices another rule version and any move away from a zero cost", () => {
    const d = buildDependencies(base)
    const zero = { currency: "EUR", amount_minor: "0", includes_vat: false }
    expect(dependencyChanges({ ...d, rule_version: "v0" }, d)).toEqual([
      "rule_version_changed",
    ])
    expect(
      dependencyChanges({ ...d, costs: { ...d.costs, ext_1: zero } }, d)
    ).toEqual(["supplier_cost_changed"])
  })
})
