import type {
  EvidenceInputs,
  ReadinessInputs,
  StoreProfile,
  StorePrice,
} from "../types"

/** Synthetic PROMPT-007 inputs with no defect (product-lifecycle.md 7.2). */

export const NOW = "2026-12-11T12:00:00.000Z"
export const HASH = "c".repeat(64)

export function store(patch: Partial<StoreProfile> = {}): StoreProfile {
  return {
    id: "store_a",
    sales_channel_id: "sc_a",
    publishable_key_id: "apk_a",
    price_list_id: "plist_a",
    market: "nl",
    currency: "eur",
    locales: ["nl-NL"],
    storefront_url: "https://store-a.example.test",
    publication_enabled: true,
    restart_required: false,
    measurement_cart_counts_enabled: false,
    created_at: NOW,
    ...patch,
  }
}

export const price = (
  variant_id: string,
  amount: string,
  market: StorePrice["market"] = "nl"
): StorePrice => ({
  variant_id,
  market,
  amount,
  currency: "eur",
  tax_inclusive: true,
})

/** Two variants, one market, every check ready. */
export function readyInputs(
  patch: Partial<ReadinessInputs> = {}
): ReadinessInputs {
  return {
    store: store(),
    store_setup_ok: true,
    variant_ids: ["variant_1", "variant_2"],
    markets: ["nl"],
    prices: [price("variant_1", "2500"), price("variant_2", "3000")],
    stock_fresh: true,
    cost_fresh: true,
    shipping_option_markets: ["nl"],
    open_duplicate_matches: 0,
    ...patch,
  }
}

export function evidenceInputs(
  patch: Partial<EvidenceInputs> = {}
): EvidenceInputs {
  return {
    link_id: "splink_1",
    store_id: "store_a",
    validation_run_id: "vrun_1",
    prices: [
      { ...price("variant_1", "2500"), margin_bp: 3100 },
      { ...price("variant_2", "3000"), margin_bp: 3400 },
    ],
    catalogue_hash: HASH,
    ...patch,
  }
}
