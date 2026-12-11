import { checkFinishInput } from "../../../../modules/product-validation/rules"
import { ProductValidationError } from "../../../../modules/product-validation/errors"
import type {
  AttestationRow,
  CostInputRow,
  ValidationRunRow,
} from "../../../../modules/product-validation/service"
import {
  checkTransition,
  type LifecycleState,
} from "../../../../modules/lifecycle/rules"
import {
  LockContentionError,
  type LockPort,
} from "../../../supplier/orchestrator/lock"
import type { AttestationKind, CheckResult } from "../../types"
import { buildInputs } from "../inputs"
import type {
  ImageChecker,
  RawPrice,
  RawValidation,
  StoreContext,
  ValidationDeps,
  ValidationStore,
} from "../ports"
import { ValidationError } from "../run"
import { notChecked } from "../run"

/** In-memory stand-ins for the validation ports (unit tests only). */

/** Knows local demo images only and never opens a connection. */
export const fakeImageChecker: ImageChecker = async (urls) =>
  urls.map((url) =>
    /^\/demo\/[A-Za-z0-9._-]+\.svg$/.test(url)
      ? { ...notChecked(url), kind: "local_demo", outcome: "ok", format: "svg" }
      : notChecked(url)
  )

/** Sets fields of a translation row, or adds the row. */
export function translate(
  raw: RawValidation,
  locale_code: string,
  reference_id: string,
  fields: Record<string, unknown>
) {
  const row = raw.translations.find(
    (t) => t.reference_id === reference_id && t.locale_code === locale_code
  )
  if (row) row.translations = { ...row.translations, ...fields }
  else
    raw.translations.push({ reference_id, locale_code, translations: fields })
}

export const NOW = new Date("2026-12-11T12:00:00.000Z")
export const RECENT = new Date("2026-12-11T11:00:00.000Z")

export const price = (
  amount: unknown,
  p: Partial<RawPrice> = {}
): RawPrice => ({
  currency_code: "eur",
  amount,
  price_list_id: null,
  price_list: null,
  min_quantity: null,
  max_quantity: null,
  rules_count: 0,
  rules: [],
  ...p,
})
export const regionPrice = (
  amount: unknown,
  region_id: string,
  p: Partial<RawPrice> = {}
) =>
  price(amount, {
    rules_count: 1,
    rules: [{ attribute: "region_id", operator: "eq", value: region_id }],
    ...p,
  })

const cost = (
  link_id: string | null,
  market: "nl" | "de",
  kind: CostInputRow["kind"],
  value: string
): CostInputRow => ({
  id: `vcost_${market}_${kind}`,
  link_id,
  market,
  kind,
  value,
  entered_by: "user_1",
  entered_at: RECENT,
})

/** Rows of a product with nothing wrong, attested for its current content. */
export function validRaw(patch: Partial<RawValidation> = {}): RawValidation {
  const raw: RawValidation = {
    now: NOW,
    link: {
      id: "splink_1",
      supplier_id: "synthetic-supplier",
      product_id: "prod_1",
      content_hash: "c1",
      last_result: "applied",
      last_run_id: "run_1",
      quarantine: null,
    },
    supplier_variants: [
      {
        external_variant_id: "ext_1",
        variant_id: "variant_1",
        sku: "SYN-MUG-1",
        gtin: "4006381333931",
        raw_identifiers: null,
      },
      {
        external_variant_id: "ext_2",
        variant_id: "variant_2",
        sku: "SYN-MUG-2",
        gtin: null,
        raw_identifiers: null,
      },
    ],
    quality: {
      score: 85,
      rules_version: "q1",
      components: [],
      computed_at: RECENT,
    },
    runs: [
      { id: "run_1", status: "succeeded", finished_at: RECENT },
      { id: "run_2", status: "partial", finished_at: RECENT },
    ],
    offers: ["ext_1", "ext_2"].map((external_variant_id) => ({
      external_variant_id,
      stock_state: "in_stock",
      stock_observed_at: RECENT,
      stock_stale: false,
      stock_run_id: "run_1",
      cost_currency: "EUR",
      cost_amount_minor: "1500",
      cost_includes_vat: false,
      cost_status: "valid",
      cost_observed_at: RECENT,
      cost_run_id: "run_1",
    })),
    supplier: { status: "active", health: "healthy" },
    score: { id: "rscore_1", disqualifiers: [] },
    open_match_ids: [],
    pending_cost_alert_ids: [],
    promotions: [],
    product: {
      id: "prod_1",
      title: "Blaue Tasse",
      subtitle: "Für jeden Tag",
      description: "Eine blaue Tasse aus Keramik mit 300 ml Inhalt.",
      thumbnail: "/demo/mug.svg",
      image_urls: ["/demo/mug.svg", "/demo/cap.svg"],
      categories: ["pcat_1", "pcat_2"].map((id) => ({
        id,
        is_active: true,
        is_internal: false,
      })),
      options: [
        {
          id: "opt_1",
          title: "Farbe",
          values: [
            { id: "optval_1", value: "Blau" },
            { id: "optval_2", value: "Weiß" },
          ],
        },
      ],
      variants: [
        {
          id: "variant_1",
          title: "Blau",
          sku: "SYN-MUG-1",
          manage_inventory: true,
          thumbnail: null,
          allow_backorder: false,
          options: [
            { option_id: "opt_1", value_id: "optval_1", value: "Blau" },
          ],
          prices: [price(48.4)],
        },
        {
          id: "variant_2",
          title: "Weiß",
          sku: "SYN-MUG-2",
          manage_inventory: true,
          thumbnail: null,
          allow_backorder: false,
          options: [
            { option_id: "opt_1", value_id: "optval_2", value: "Weiß" },
          ],
          prices: [price(48.4)],
        },
      ],
    },
    translations: [
      {
        reference_id: "prod_1",
        locale_code: "nl-NL",
        translations: {
          title: "Blauwe mok",
          description: "Een blauwe mok van keramiek met 300 ml inhoud.",
          subtitle: "Voor elke dag",
        },
      },
      ...Object.entries({
        opt_1: { title: "Kleur" },
        optval_1: { value: "Blauw" },
        optval_2: { value: "Wit" },
        variant_1: { title: "Blauw" },
        variant_2: { title: "Wit" },
      }).map(([reference_id, translations]) => ({
        reference_id,
        locale_code: "nl-NL",
        translations,
      })),
    ],
    regions: [
      { id: "reg_nl", currency_code: "eur", countries: ["nl"] },
      { id: "reg_de", currency_code: "eur", countries: ["de"] },
    ],
    price_preferences: [
      { attribute: "currency_code", value: "eur", is_tax_inclusive: true },
      { attribute: "region_id", value: "reg_nl", is_tax_inclusive: true },
      { attribute: "region_id", value: "reg_de", is_tax_inclusive: true },
    ],
    shipping_options: ["nl", "de"].map((m) => ({
      id: `so_${m}`,
      type_code: "demo-test",
      rules: [
        { attribute: "enabled_in_store", operator: "eq", value: "true" },
        { attribute: "is_return", operator: "eq", value: "false" },
      ],
      countries: [m],
      in_storefront_channel: true,
      fulfillment_set_type: "shipping",
      provider_enabled: true,
      price_type: "flat",
      prices: [price(0)],
    })),
    cost_inputs: (["nl", "de"] as const).flatMap((m) => [
      cost("splink_1", m, "shipping_cost_minor", "500"),
      cost(null, m, "payment_fee_bp", "200"),
      cost(null, m, "payment_fee_fixed_minor", "25"),
    ]),
    attestations: [],
    image_hosts: [],
    ...patch,
  }
  if (!patch.attestations) raw.attestations = attested(raw)
  return raw
}

export const attested = (
  raw: RawValidation,
  kinds: AttestationKind[] = ["safety", "legal", "ip"]
): AttestationRow[] =>
  kinds.map((kind) => ({
    id: `vatt_${kind}`,
    link_id: raw.link.id,
    kind,
    decision: "confirmed",
    reason_code: "evidence_reviewed",
    catalogue_hash: buildInputs(raw, []).catalogue_hash,
    decided_by: "user_1",
    decided_at: RECENT,
  }))

/** A store selling in NL, with its own list and channel (section 7.2). */
export const STORE_NL: StoreContext = {
  id: "acstore_nl",
  sales_channel_id: "sc_nl",
  price_list_id: "plist_nl",
  market: "nl",
}
export const STORE_DE: StoreContext = {
  id: "acstore_de",
  sales_channel_id: "sc_de",
  price_list_id: "plist_de",
  market: "de",
}

/** A row of a store's own list, shaped as section 7.2 allows. */
export const storePrice = (
  store: StoreContext,
  amount: unknown,
  p: Partial<RawPrice> = {}
): RawPrice =>
  price(amount, {
    price_list_id: store.price_list_id,
    price_list: {
      type: "override",
      status: "active",
      starts_at: null,
      ends_at: null,
      rules_count: 1,
      rules: [
        { attribute: "sales_channel_id", values: [store.sales_channel_id] },
      ],
    },
    ...p,
  })

/**
 * Adds a store price to every variant of `raw`, and what Medusa calculates
 * for it, unless `calculated` is false.
 */
export function withStorePrice(
  raw: RawValidation,
  store: StoreContext,
  amount: number,
  { calculated = true }: { calculated?: boolean } = {}
): RawValidation {
  for (const v of raw.product?.variants ?? []) {
    v.prices.push(storePrice(store, amount))
    if (calculated)
      raw.calculated = [
        ...(raw.calculated ?? []).filter(
          (c) => !(c.variant_id === v.id && c.market === store.market)
        ),
        {
          variant_id: v.id,
          market: store.market,
          amount,
          currency_code: "eur",
          price_list_id: store.price_list_id,
        },
      ]
  }
  return raw
}

export class FakeWorld {
  /** Rows as stored now; tests change them, or replace them per load. */
  raw: RawValidation | null = validRaw()
  onLoad: ((n: number) => void | Promise<void>) | null = null
  loads = 0
  state: number | null = 4
  transitions: Record<string, unknown>[] = []
  failTransitions = 0
  runs: (ValidationRunRow & { results: CheckResult[] })[] = []
  attestations: Record<string, unknown>[] = []
  costInputs: Record<string, unknown>[] = []
  stores = new Map<string, StoreContext>([
    [STORE_NL.id, STORE_NL],
    [STORE_DE.id, STORE_DE],
  ])
  /** Store IDs whose setup check fails. */
  misconfigured = new Set<string>()
  locks = new Map<string, string>()
  lockError: Error | null = null
  acquired = 0

  store = {
    startRun: async (i: {
      link_id: string
      product_id: string
      store_id?: string | null
      rule_version: string
    }) => {
      const run = {
        ...i,
        id: `vrun_${this.runs.length + 1}`,
        store_id: i.store_id ?? null,
        status: "pending" as const,
        effective_status: "pending" as const,
        started_at: NOW,
        finished_at: null,
        input_hash: null,
        dependencies: null,
        expired_at: null,
        expired_reason: null,
        results: [],
      }
      this.runs.push(run)
      return run
    },
    finishRun: async (
      id: string,
      input: Parameters<ValidationStore["finishRun"]>[1]
    ) => {
      // The real storage guard, so a refused combination fails here too.
      const c = checkFinishInput(input)
      const run = this.runs.find((r) => r.id === id)!
      const later = this.runs.slice(this.runs.indexOf(run) + 1)
      if (
        later.some(
          (r) => r.link_id === run.link_id && r.store_id === run.store_id
        )
      )
        throw new ProductValidationError(
          "run_superseded",
          409,
          "a later run of this link has started"
        )
      Object.assign(run, {
        status: c.status,
        effective_status: c.status,
        input_hash: c.input_hash,
        dependencies: JSON.parse(JSON.stringify(c.dependencies)),
        results: input.results,
        finished_at: NOW,
      })
      return run
    },
    latestFinishedRun: async (
      link_id: string,
      store_id: string | null = null
    ) =>
      [...this.runs]
        .reverse()
        .find(
          (r) =>
            r.link_id === link_id && r.store_id === store_id && r.finished_at
        ) ?? null,
    latestFinishedRunsByStore: async (link_id: string) => {
      const latest = new Map<string | null, ValidationRunRow>()
      for (const r of this.runs)
        if (r.link_id === link_id && r.finished_at) latest.set(r.store_id, r)
      // As storage orders them: by store, the runs without one last.
      return [...latest.values()].sort((a, b) =>
        a.store_id === b.store_id
          ? 0
          : a.store_id === null
            ? 1
            : b.store_id === null
              ? -1
              : a.store_id < b.store_id
                ? -1
                : 1
      )
    },
    addAttestation: async (i: Record<string, unknown>) => {
      this.attestations.push(i)
      return i
    },
    addCostInput: async (i: Record<string, unknown>) => {
      this.costInputs.push(i)
      return i
    },
  }

  lock: LockPort = {
    acquire: async (key, owner) => {
      if (this.lockError) throw this.lockError
      const held = this.locks.get(key)
      if (held && held !== owner) throw new LockContentionError()
      this.locks.set(key, owner)
      this.acquired++
    },
    release: async (key, owner) => {
      // Like the locking module: never somebody else's lock.
      if (this.locks.get(key) === owner) this.locks.delete(key)
    },
  }

  deps: ValidationDeps = {
    source: {
      findLink: async () =>
        this.raw && { product_id: this.raw.link.product_id },
      load: async (_link_id: string, store?: StoreContext | null) => {
        await this.onLoad?.(++this.loads)
        return (
          this.raw && { ...structuredClone(this.raw), store: store ?? null }
        )
      },
    },
    stores: {
      forRun: async (store_id: string) => {
        const s = this.stores.get(store_id)
        if (!s)
          throw new ValidationError("store_not_found", 404, "store not found")
        if (this.misconfigured.has(store_id))
          throw new ValidationError(
            "store_misconfigured",
            409,
            "store setup is not valid"
          )
        return s
      },
      find: async (store_id: string) => this.stores.get(store_id) ?? null,
    },
    store: this.store as unknown as ValidationStore,
    lifecycle: {
      currentState: async () => this.state,
      recordTransition: async (t) => {
        if (this.failTransitions > 0) {
          this.failTransitions--
          throw new Error("process stopped")
        }
        checkTransition(
          this.state as LifecycleState,
          t.from as LifecycleState,
          t.to as LifecycleState
        )
        this.state = t.to
        this.transitions.push(t)
      },
    },
    lock: this.lock,
    checkImages: fakeImageChecker,
  }
}
