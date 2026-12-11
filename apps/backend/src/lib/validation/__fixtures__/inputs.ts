import type { ValidationInputs } from "../types"

const NOW = "2026-12-11T12:00:00.000Z"
const RECENT = "2026-12-11T11:00:00.000Z"
const HASH = "a".repeat(64)

/**
 * Synthetic inputs with no defect. Entered costs and the demo shipping option
 * mean the best possible run status is `passed_with_warnings`.
 * Margin per market: NL gross 4840 -> net 4000, DE gross 4760 -> net 4000;
 * cost 1500, shipping 500, fee 2 % + 25.
 */
export function validInputs(
  patch: Partial<ValidationInputs> = {}
): ValidationInputs {
  const cost = (
    link_id: string | null,
    market: "nl" | "de",
    kind: ValidationInputs["cost_inputs"][number]["kind"],
    value: string
  ) => ({
    id: `vcost_${kind}_${market}`,
    link_id,
    market,
    kind,
    value,
    entered_by: "user_1",
    entered_at: RECENT,
  })
  const attest = (kind: "safety" | "legal" | "ip") => ({
    id: `vatt_${kind}`,
    kind,
    decision: "confirmed" as const,
    reason_code: "evidence_reviewed",
    catalogue_hash: HASH,
    decided_by: "user_1",
    decided_at: RECENT,
  })
  return {
    link_id: "splink_1",
    product_id: "prod_1",
    now: NOW,
    link: {
      content_hash: "c1",
      quarantine: null,
      last_result: "applied",
      last_run_id: "run_1",
    },
    quality_score: 85,
    research: { score_id: "rscore_1", disqualifiers: [] },
    open_match_ids: [],
    supplier: {
      id: "synthetic-supplier",
      status: "active",
      health: "healthy",
      runs: ["succeeded", "succeeded"],
      stock_max_age_minutes: 1440,
      cost_max_age_minutes: 10080,
      price_alert_threshold_bp: 1000,
    },
    supplier_variants: [
      {
        external_variant_id: "ext_1",
        variant_id: "variant_1",
        sku: "SYN-MUG-1",
        gtin: "4006381333931",
        stock_state: "in_stock",
        stock_observed_at: RECENT,
        stock_stale: false,
        stock_run_id: "run_1",
        cost_run_id: "run_1",
        cost: { currency: "EUR", amount_minor: "1500" },
        cost_includes_vat: false,
        cost_status: "valid",
        cost_observed_at: RECENT,
      },
    ],
    pending_cost_alert_ids: [],
    automatic_promotion_ids: [],
    catalogue_hash: HASH,
    price_hash: "b".repeat(64),
    category_ids: ["pcat_1"],
    variants: [
      {
        id: "variant_1",
        sku: "SYN-MUG-1",
        manage_inventory: true,
        allow_backorder: false,
        options: { Farbe: "Blau" },
        shown_options: {
          "de-DE": { Farbe: "Blau" },
          "nl-NL": { Kleur: "Blauw" },
        },
      },
    ],
    content: {
      "de-DE": {
        title: "Blaue Tasse",
        description: "Eine blaue Tasse aus Keramik mit 300 ml Inhalt.",
      },
      "nl-NL": {
        title: "Blauwe mok",
        description: "Een blauwe mok van keramiek met 300 ml inhoud.",
      },
    },
    other_texts: [
      { locale: "de-DE", field: "option.opt_1.title", text: "Farbe" },
      { locale: "de-DE", field: "option.opt_1.value.1", text: "Weiß" },
      { locale: "nl-NL", field: "option.opt_1.title", text: "Kleur" },
      { locale: "nl-NL", field: "option.opt_1.value.1", text: "Wit" },
    ],
    untranslated: [],
    images: [
      {
        url: "/demo/mug.svg",
        kind: "local_demo",
        outcome: "ok",
        format: "svg",
        width: null,
        height: null,
        bytes: null,
        checked_at: null,
      },
    ],
    storefront_image_hosts: [],
    prices: [
      {
        variant_id: "variant_1",
        market: "nl",
        price: { currency: "EUR", amount_minor: "4840" },
        includes_vat: true,
      },
      {
        variant_id: "variant_1",
        market: "de",
        price: { currency: "EUR", amount_minor: "4760" },
        includes_vat: true,
      },
    ],
    shipping_options: [
      { market: "nl", id: "so_nl", is_demo: true },
      { market: "de", id: "so_de", is_demo: true },
    ],
    cost_inputs: (["nl", "de"] as const).flatMap((m) => [
      cost("splink_1", m, "shipping_cost_minor", "500"),
      cost(null, m, "payment_fee_bp", "200"),
      cost(null, m, "payment_fee_fixed_minor", "25"),
    ]),
    attestations: [attest("safety"), attest("legal"), attest("ip")],
    ...patch,
  }
}
