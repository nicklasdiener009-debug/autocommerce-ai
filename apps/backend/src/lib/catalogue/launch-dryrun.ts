import { gpsrRequired, gpsrStatus, safetyFromRow } from "../product-safety"
import { parseCsv } from "../../modules/catalogue-import/lib/csv"
import {
  COST_COMPONENT_KEYS,
  type CostClass,
  type CostComponentKey,
  type CostModel,
} from "../pricing/cost-model"
import { recommendPrice, type PriceEvidence } from "../pricing/recommend"
import {
  D030_MIN_CONTRIBUTION_MARGIN_BP,
  type PricingRuleSet,
} from "../pricing/rules"

/**
 * Launch catalogue dry run (B164-04). Pure: reads a supplier feed (CSV with
 * the acme-products columns), builds a cost model per variant, asks the same
 * `recommendPrice` the pricing module uses (margin floor 20 percent, D-043:
 * no category overrides, missing cost = breach) and lists what would be
 * unsellable and why. Writes nothing and calls no network.
 */

export type DryRunConfig = {
  currency: "eur"
  /** Per-unit costs the feed does not carry, in minor units (estimates, labelled). */
  supplier_shipping_minor: number
  packaging_minor: number
  vat_bp: number
  fee_bp: number
  fee_fixed_minor: number
  /** Seed price = supplier cost x this multiplier x VAT, before the floor search. */
  seed_multiplier_bp: number
  /** GPSR Art. 19 data required to be sellable (B168-11); default from CATALOGUE_GPSR_REQUIRED. */
  require_gpsr: boolean
}

export const DEFAULT_CONFIG: DryRunConfig = {
  currency: "eur",
  supplier_shipping_minor: 495,
  packaging_minor: 0,
  vat_bp: 2100,
  fee_bp: 290,
  fee_fixed_minor: 25,
  seed_multiplier_bp: 20000,
  get require_gpsr() {
    return gpsrRequired()
  },
}

export type VariantVerdict = {
  line: number
  sku: string
  product_id: string
  cost_minor: number | null
  stock: number | null
  sellable: boolean
  price_minor: number | null
  margin_bp: number | null
  reasons: string[]
  notes: string[]
}

export type DryRunReport = {
  floor_bp: number
  total: number
  sellable: number
  unsellable: number
  variants: VariantVerdict[]
}

/** "11,50" or "11.50" -> 1150; anything else -> null. No float maths. */
export function parseMinor(text: string | undefined): number | null {
  const m = /^\s*(\d{1,9})(?:[.,](\d{1,2}))?\s*$/.exec(text ?? "")
  if (!m) return null
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0")
}

function costModel(
  v: { sku: string; cost: number | null },
  cfg: DryRunConfig
): CostModel {
  const amount: Record<CostComponentKey, number | null> = Object.fromEntries(
    COST_COMPONENT_KEYS.map((k) => [k, 0])
  ) as Record<CostComponentKey, number | null>
  amount.supplier_cost = v.cost
  amount.supplier_shipping = cfg.supplier_shipping_minor
  amount.packaging = cfg.packaging_minor
  amount.payment_fee = 0
  const klass = (k: CostComponentKey): CostClass =>
    amount[k] === null
      ? "missing"
      : k === "supplier_cost"
        ? "known"
        : "estimated"
  return {
    version: "cost-v1",
    variant_id: v.sku,
    store_id: "dryrun",
    market: "nl",
    currency: cfg.currency,
    components: Object.fromEntries(
      COST_COMPONENT_KEYS.map((k) => [
        k,
        {
          amount_minor: amount[k],
          currency: cfg.currency,
          class: klass(k),
          source_ref: amount[k] === null ? null : `dryrun:${k}`,
        },
      ])
    ) as CostModel["components"],
  }
}

export function evaluateFeed(
  csv: string,
  cfg: DryRunConfig = DEFAULT_CONFIG,
  now = "2026-12-19T00:00:00Z"
): DryRunReport {
  const rows = parseCsv(csv)
  const header = (rows[0]?.cells ?? []).map((h) => h.trim())
  const col = (name: string) => header.indexOf(name)
  const need = ["variant_id", "net_price", "currency"]
  const missingCols = need.filter((n) => col(n) < 0)
  if (missingCols.length) {
    throw new Error(`feed lacks column(s): ${missingCols.join(", ")}`)
  }
  const rules: PricingRuleSet = {
    version: "dryrun-v1",
    min_contribution_margin_bp: D030_MIN_CONTRIBUTION_MARGIN_BP,
    max_change_bp: 100000,
    min_hours_between_changes: 0,
    rounding: "ends_95",
    currency: cfg.currency,
  }
  const evidence: PriceEvidence = {
    vat_bp: cfg.vat_bp,
    vat_basis: "test_configuration",
    fee_schedule: {
      fee_bp: cfg.fee_bp,
      fee_fixed_minor: cfg.fee_fixed_minor,
      class: "estimated",
    },
    now,
    last_change_at: null,
    competitor: { status: "unavailable" },
    demand: { status: "unavailable" },
  }
  const get = (cells: string[], name: string) =>
    col(name) < 0 ? "" : (cells[col(name)] ?? "").trim()

  const variants: VariantVerdict[] = rows.slice(1).map(({ line, cells }) => {
    const sku = get(cells, "sku") || get(cells, "variant_id")
    const reasons: string[] = []
    const notes: string[] = []
    const cost = parseMinor(get(cells, "net_price"))
    const qtyText = get(cells, "qty")
    const stock = /^\d+$/.test(qtyText) ? Number(qtyText) : null
    if (cfg.require_gpsr) {
      reasons.push(...gpsrStatus(safetyFromRow((n) => get(cells, n))).reasons)
    }
    if (cost === null) reasons.push("missing_cost")
    else if (cost === 0) reasons.push("zero_cost")
    if (get(cells, "currency").toLowerCase() !== cfg.currency)
      reasons.push("unsupported_currency")
    if (!get(cells, "images")) notes.push("no_image")
    if (!get(cells, "category")) notes.push("no_category")
    if (stock === 0) notes.push("out_of_stock")
    if (stock === null) notes.push("stock_unknown")

    let price: number | null = null
    let margin: number | null = null
    if (reasons.length === 0 && cost !== null) {
      const seed = Math.max(
        1,
        Math.round(
          ((cost * cfg.seed_multiplier_bp) / 10000) * (1 + cfg.vat_bp / 10000)
        )
      )
      const rec = recommendPrice(
        costModel({ sku, cost }, cfg),
        seed,
        rules,
        evidence
      )
      if (
        rec.proposed_minor === null &&
        rec.reason_codes.includes("current_price_compliant") &&
        rec.estimated_margin_bp !== null &&
        rec.estimated_margin_bp >= D030_MIN_CONTRIBUTION_MARGIN_BP
      ) {
        price = seed
        margin = rec.estimated_margin_bp
      } else if (rec.proposed_minor === null) {
        reasons.push(
          ...(rec.reason_codes.filter((c) => !/_unavailable$/.test(c)) || [])
        )
        if (!reasons.length) reasons.push("no_compliant_price")
      } else {
        price = rec.proposed_minor
        margin = rec.estimated_margin_bp
      }
    }
    return {
      line,
      sku,
      product_id: get(cells, "product_id"),
      cost_minor: cost,
      stock,
      sellable: reasons.length === 0 && price !== null,
      price_minor: price,
      margin_bp: margin,
      reasons,
      notes,
    }
  })
  const sellable = variants.filter((v) => v.sellable).length
  return {
    floor_bp: D030_MIN_CONTRIBUTION_MARGIN_BP,
    total: variants.length,
    sellable,
    unsellable: variants.length - sellable,
    variants,
  }
}

export function renderReport(r: DryRunReport): string {
  const out = [
    "# Catalogue launch dry run",
    "",
    `Margin floor ${r.floor_bp / 100}% (no category overrides; missing cost = breach).`,
    `Variants ${r.total}, sellable ${r.sellable}, unsellable ${r.unsellable}.`,
    "Shipping and fee inputs are estimates (see the config), the VAT rate is the D-021 test configuration.",
    "",
    "| line | sku | cost | price | margin | verdict | why |",
    "|---|---|---|---|---|---|---|",
  ]
  const eur = (m: number | null) => (m === null ? "-" : (m / 100).toFixed(2))
  for (const v of r.variants) {
    out.push(
      `| ${v.line} | ${v.sku} | ${eur(v.cost_minor)} | ${eur(v.price_minor)} | ${
        v.margin_bp === null ? "-" : (v.margin_bp / 100).toFixed(1) + "%"
      } | ${v.sellable ? "sellable" : "UNSELLABLE"} | ${[...v.reasons, ...v.notes].join(", ")} |`
    )
  }
  return out.join("\n") + "\n"
}
