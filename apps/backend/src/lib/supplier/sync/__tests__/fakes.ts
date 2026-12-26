import type { CostObservation, StockObservation } from "../../contract"
import { loweredLevel, SyncError } from "../ports"
import type {
  AckWrite,
  AlertRow,
  CostHistoryInput,
  InventoryPort,
  InventoryVariant,
  LevelLower,
  LevelWrite,
  OfferCommit,
  OfferRow,
  OfferStore,
  ProductOwnerLookup,
  SupplierLookup,
  StockHoldInput,
  StockHoldResolution,
  StockHoldRow,
  StockHoldStatus,
  StockHoldStore,
  SupplierSettings,
  VariantLink,
  VariantLinkLookup,
} from "../ports"

/** In-memory test doubles for the stock and cost services. */

export const SUP = "sup-a"
export const T0 = "2026-11-27T10:00:00.000Z"
export const NOW = new Date("2026-11-27T12:00:00.000Z")

export function supplier(
  over: Partial<SupplierSettings["mapping"]> = {},
  caps: Partial<SupplierSettings["capabilities"]> = {},
  currencies = ["EUR"]
): SupplierSettings {
  return {
    id: SUP,
    currencies,
    capabilities: {
      stock_full_snapshot: false,
      prices_full_snapshot: false,
      ...caps,
    },
    mapping: { ordering: "source_sequence", ...over },
  }
}

export function suppliers(s: SupplierSettings | null): SupplierLookup {
  return { getSupplier: async (id) => (s && s.id === id ? s : null) }
}

export class FakeLinks implements VariantLinkLookup {
  links = new Map<string, VariantLink>()
  calls = 0
  add(ext: string, variant = `var_${ext}`, product = `prod_${ext}`) {
    this.links.set(ext, {
      external_variant_id: ext,
      variant_id: variant,
      product_id: product,
    })
    return this
  }
  async findVariantLinks(supplierId: string, ids: string[]) {
    this.calls++
    return supplierId === SUP
      ? ids.flatMap((i) => (this.links.has(i) ? [this.links.get(i)!] : []))
      : []
  }
}

export class FakeInventory implements InventoryPort {
  variants = new Map<string, { external: string | null; items: string[] }>()
  levels = new Map<string, number>()
  reserved = new Map<string, number>()
  writes: LevelWrite[][] = []
  failItems = new Set<string>()
  failAll = false
  /** Adds a variant whose product is `<owner>:P-...` (default `sup-<SUP>`), with one inventory item. */
  add(
    variant: string,
    opts: { owner?: string | null; level?: number; items?: string[] } = {}
  ) {
    const items = opts.items ?? [`item_${variant}`]
    this.variants.set(variant, {
      external:
        opts.owner === null
          ? null
          : `${opts.owner ?? `sup-${SUP}`}:P-${variant}`,
      items,
    })
    if (opts.level !== undefined)
      for (const i of items) this.levels.set(i, opts.level)
    return this
  }
  level(variant: string) {
    const v = this.variants.get(variant)!
    return this.levels.has(v.items[0]) ? this.levels.get(v.items[0])! : null
  }
  async loadVariants(ids: string[]) {
    const out = new Map<string, InventoryVariant>()
    for (const id of ids) {
      const v = this.variants.get(id)
      if (!v) continue
      out.set(id, {
        variant_id: id,
        product_external_id: v.external,
        items: v.items.map((i) => ({
          inventory_item_id: i,
          level: this.levels.has(i) ? this.levels.get(i)! : null,
          reserved: this.reserved.get(i) ?? 0,
        })),
      })
    }
    return out
  }
  async setLevels(writes: LevelWrite[]) {
    if (
      this.failAll ||
      writes.some((w) => this.failItems.has(w.inventory_item_id))
    ) {
      throw new Error("inventory write failed")
    }
    for (const w of writes) {
      if (w.create === this.levels.has(w.inventory_item_id))
        throw new Error("create/update mismatch")
      this.levels.set(w.inventory_item_id, w.quantity)
    }
    this.writes.push(writes)
  }
  async lowerLevels(lowers: LevelLower[]) {
    if (
      this.failAll ||
      lowers.some((w) => this.failItems.has(w.inventory_item_id))
    ) {
      throw new Error("inventory write failed")
    }
    const writes: LevelWrite[] = []
    for (const w of lowers) {
      // reads the current level and reservation, as the adapter does under the item lock
      if (!this.levels.has(w.inventory_item_id)) continue
      const q = loweredLevel(
        this.levels.get(w.inventory_item_id)!,
        this.reserved.get(w.inventory_item_id) ?? 0,
        w.target
      )
      if (q === null) continue
      this.levels.set(w.inventory_item_id, q)
      writes.push({
        inventory_item_id: w.inventory_item_id,
        quantity: q,
        create: false,
      })
    }
    if (writes.length) this.writes.push(writes)
  }
}

/**
 * Product ownership for the cost sync: every variant belongs to a
 * `sup-<SUP>` product unless `owner` maps it elsewhere (null = seed/admin
 * product without external_id, `missing` = no such variant).
 */
export class FakeOwners implements ProductOwnerLookup {
  owner = new Map<string, string | null | "missing">()
  async loadVariants(ids: string[]) {
    const out = new Map<string, InventoryVariant>()
    for (const id of ids) {
      const o = this.owner.has(id) ? this.owner.get(id)! : `sup-${SUP}`
      if (o === "missing") continue
      out.set(id, {
        variant_id: id,
        product_external_id: o === null ? null : `${o}:P-${id}`,
        items: [],
      })
    }
    return out
  }
}

let seq = 0
export class MemoryStore implements OfferStore {
  offers = new Map<string, OfferRow>()
  history: (CostHistoryInput & { id: string })[] = []
  alerts = new Map<string, AlertRow>()
  failCommitFor = new Set<string>()
  commits = 0

  async listOffers(supplierId: string, ids?: string[]) {
    return [...this.offers.values()]
      .filter(
        (o) =>
          o.supplier_id === supplierId &&
          (!ids || ids.includes(o.external_variant_id))
      )
      .map((o) => ({ ...o }))
  }
  async listObservedBefore(
    supplierId: string,
    domain: "stock" | "cost",
    before: string
  ) {
    const f = domain === "stock" ? "stock_observed_at" : "cost_observed_at"
    return (await this.listOffers(supplierId)).filter(
      (o) => o[f] && Date.parse(o[f]!) < Date.parse(before)
    )
  }
  async maxOrderAt(supplierId: string, domain: "stock" | "cost") {
    const f = domain === "stock" ? "stock_order_at" : "cost_order_at"
    const ts = (await this.listOffers(supplierId))
      .map((o) => o[f])
      .filter(Boolean) as string[]
    return ts.length
      ? ts.sort((a, b) => Date.parse(b) - Date.parse(a))[0]
      : null
  }
  async ensureOffers(
    identities: {
      supplier_id: string
      external_variant_id: string
      variant_id: string | null
      product_id: string | null
    }[]
  ) {
    for (const i of identities) {
      const existing = [...this.offers.values()].find(
        (o) =>
          o.supplier_id === i.supplier_id &&
          o.external_variant_id === i.external_variant_id
      )
      if (existing) {
        existing.variant_id = i.variant_id
        existing.product_id = i.product_id
        continue
      }
      const id = `soffer_${++seq}`
      this.offers.set(id, { ...emptyOffer(), id, ...i })
    }
    return this.listOffers(
      identities[0].supplier_id,
      identities.map((i) => i.external_variant_id)
    )
  }
  async listOpenAlerts(offerIds: string[]) {
    return [...this.alerts.values()]
      .filter((a) => a.status === "open" && offerIds.includes(a.offer_id))
      .map((a) => ({ ...a }))
  }
  async getAlert(id: string) {
    const a = this.alerts.get(id)
    return a ? { ...a } : null
  }
  async commit(c: OfferCommit) {
    // All or nothing, like the module's transaction.
    for (const o of c.offers) {
      if (!this.offers.has(o.id)) throw new Error("offer not found")
      if (this.failCommitFor.has(this.offers.get(o.id)!.external_variant_id))
        throw new Error("db error")
    }
    for (const a of c.alerts_update)
      if (!this.alerts.has(a.id)) throw new Error("alert not found")
    // Same rule as the module: acknowledging a closed alert is dropped,
    // any other change to it fails the commit.
    const alertUpdates = c.alerts_update.filter((a) => {
      if (this.alerts.get(a.id)!.status === "open") return true
      if (a.status === "acknowledged") return false
      throw new Error("alert_not_open")
    })
    this.commits++
    for (const o of c.offers) Object.assign(this.offers.get(o.id)!, o)
    for (const h of c.history) this.history.push({ ...h, id: `scost_${++seq}` })
    for (const a of c.alerts_create) {
      const id = `spalert_${++seq}`
      this.alerts.set(id, {
        ...a,
        id,
        status: "open",
        resolution: null,
        acknowledged_at: null,
        acknowledged_by: null,
      })
    }
    for (const a of alertUpdates) Object.assign(this.alerts.get(a.id)!, a)
  }
  /** Runs before each acknowledge write (to simulate a concurrent run). */
  beforeAcknowledge: (() => void) | null = null
  acknowledges = 0
  async acknowledge(w: AckWrite) {
    this.beforeAcknowledge?.()
    const alert = this.alerts.get(w.alert.id)
    if (!alert || alert.status !== "open") {
      throw new SyncError("alert_not_open", "alert_not_open")
    }
    if (w.offer) {
      const o = this.offers.get(w.offer.patch.id)
      const e = w.offer.expect
      if (
        !o ||
        o.cost_currency !== e.cost_currency ||
        o.cost_amount_minor !== e.cost_amount_minor ||
        o.cost_source_sequence !== e.cost_source_sequence ||
        o.cost_order_at !== e.cost_order_at
      ) {
        throw new SyncError("cost_changed", "cost_changed")
      }
      Object.assign(o, w.offer.patch)
      if (w.history) this.history.push({ ...w.history, id: `scost_${++seq}` })
    }
    this.acknowledges++
    Object.assign(alert, { ...w.alert, status: "acknowledged" })
  }

  /** State without bookkeeping, for comparisons. */
  snapshot() {
    return {
      offers: [...this.offers.values()].sort((a, b) =>
        a.external_variant_id.localeCompare(b.external_variant_id)
      ),
      history: this.history.length,
      alerts: [...this.alerts.values()]
        .map((a) => `${a.offer_id}:${a.type}:${a.status}`)
        .sort(),
    }
  }
}

export function emptyOffer(): Omit<
  OfferRow,
  "id" | "supplier_id" | "external_variant_id" | "variant_id" | "product_id"
> {
  return {
    stock_state: null,
    stock_quantity: null,
    stock_source_updated_at: null,
    stock_source_sequence: null,
    stock_order_at: null,
    stock_observed_at: null,
    stock_run_id: null,
    stock_level_sequence: null,
    stock_level_order_at: null,
    stock_stale: false,
    cost_currency: null,
    cost_amount_minor: null,
    cost_includes_vat: null,
    cost_source_updated_at: null,
    cost_source_sequence: null,
    cost_order_at: null,
    cost_observed_at: null,
    cost_run_id: null,
    previous_cost_amount_minor: null,
    previous_cost_currency: null,
    cost_status: null,
    cost_baseline_currency: null,
    cost_baseline_amount_minor: null,
    rrp_currency: null,
    rrp_amount_minor: null,
  }
}

export function stock(
  ext: string,
  over: Partial<StockObservation> = {}
): StockObservation {
  return {
    supplier_id: SUP,
    external_variant_id: ext,
    stock_state: "in_stock",
    quantity: 5,
    observed_at: T0,
    run_id: "ssrun_1",
    source_sequence: "1",
    ...over,
  }
}

export function cost(
  ext: string,
  amount: string,
  over: Partial<CostObservation> = {}
): CostObservation {
  return {
    supplier_id: SUP,
    external_variant_id: ext,
    cost: { currency: "EUR", amount_minor: amount },
    cost_includes_vat: false,
    observed_at: T0,
    run_id: "ssrun_1",
    source_sequence: "1",
    ...over,
  }
}

/** In-memory `StockHoldStore` with the module's rules (one active hold per supplier). */
export class MemoryHolds implements StockHoldStore {
  holds = new Map<string, StockHoldRow>()
  failClose = false
  private seq = 0

  async getActiveHold(supplierId: string) {
    const h = [...this.holds.values()].find(
      (x) => x.supplier_id === supplierId && x.status !== "closed"
    )
    return h ? { ...h } : null
  }
  async openHold(input: StockHoldInput) {
    const active = await this.getActiveHold(input.supplier_id)
    if (active && active.fingerprint === input.fingerprint)
      return { hold: active, created: false }
    if (active) await this.closeHold(active.id, "superseded", input.run_id)
    const hold: StockHoldRow = {
      ...input,
      id: `sshold_${++this.seq}`,
      status: "open",
      resolution: null,
      acknowledged_at: null,
      acknowledged_by: null,
      closed_run_id: null,
    }
    this.holds.set(hold.id, hold)
    return { hold: { ...hold }, created: true }
  }
  async closeHold(
    id: string,
    resolution: StockHoldResolution,
    runId: string | null
  ) {
    if (this.failClose) throw new Error("close failed")
    const h = this.holds.get(id)
    if (!h || h.status === "closed") return
    Object.assign(h, { status: "closed", resolution, closed_run_id: runId })
  }
  async getHold(id: string) {
    const h = this.holds.get(id)
    return h ? { ...h } : null
  }
  async acknowledgeHold(id: string, actor: string, at: string) {
    const h = this.holds.get(id)
    if (!h || h.status !== "open")
      throw new SyncError("hold_not_open", "stock hold is not open")
    Object.assign(h, {
      status: "acknowledged",
      acknowledged_at: at,
      acknowledged_by: actor,
    })
    return { ...h }
  }
  async listHolds(f: {
    supplier_id?: string
    status?: StockHoldStatus
    take: number
  }) {
    return [...this.holds.values()]
      .filter(
        (h) =>
          (!f.supplier_id || h.supplier_id === f.supplier_id) &&
          (!f.status || h.status === f.status)
      )
      .slice(0, f.take)
      .map((h) => ({ ...h }))
  }
}
