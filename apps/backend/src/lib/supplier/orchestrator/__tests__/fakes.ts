import {
  ConnectorError,
  type ApplyResult,
  type CanonicalProduct,
  type Capabilities,
  type Checkpoint,
  type CostObservation,
  type MapResult,
  type Page,
  type RawRecord,
  type RecordMapper,
  type StockObservation,
  type SupplierConfig,
  type SyncDomain,
} from "../../contract"
import { LockContentionError, type LockPort } from "../lock"
import { unwiredPorts, type SupplierPipelinePorts } from "../ports"
import type { OrchestratorDeps } from "../run"
import type { QualityScoreRow, StoredRun, SyncEvent, SyncStore } from "../store"

/**
 * Test fakes for the orchestrator (synthetic data only). Also used by the
 * HTTP integration tests until the B/C/D implementations are wired.
 */

export const ALL_CAPS: Capabilities = {
  products: true,
  product_updates: true,
  stock: true,
  stock_full_snapshot: false,
  prices: true,
  prices_full_snapshot: false,
  content: true,
  images: true,
  metadata: false,
}

export function supplierConfig(
  over: Partial<SupplierConfig> = {}
): SupplierConfig {
  return {
    id: "acme-test",
    name: "Acme test supplier (synthetic)",
    integration_type: "json_feed",
    status: "active",
    feed: { kind: "https", url: "https://feeds.example.test/acme.json" },
    auth: { method: "bearer", secret_ref: "SUPPLIER_ACME_TOKEN" },
    markets: ["NL", "DE"],
    currencies: ["EUR"],
    categories: [],
    capabilities: { ...ALL_CAPS },
    mapping: {
      fields: {},
      decimal_separator: ".",
      cost_includes_vat: false,
      ordering: "source_timestamp",
    },
    rate_limit: { requests_per_minute: 60, max_concurrent: 1 },
    schedule: { stock: { every_minutes: 15 } },
    health: "unknown",
    last_attempted_sync_at: {},
    last_successful_sync_at: {},
    ...over,
  }
}

export function memoryStore(): SyncStore & {
  runs: StoredRun[]
  events: SyncEvent[]
  checkpoints: Map<string, Checkpoint>
  scores: Map<string, QualityScoreRow>
} {
  let n = 0
  const runs: StoredRun[] = []
  const events: SyncEvent[] = []
  const checkpoints = new Map<string, Checkpoint>()
  const scores = new Map<string, QualityScoreRow>()
  const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x))
  return {
    runs,
    events,
    checkpoints,
    scores,
    async createRun(r) {
      n += 1
      const run = clone({
        ...r,
        id: `ssrun_${String(n).padStart(4, "0")}`,
      }) as StoredRun
      runs.push(run)
      return clone(run)
    },
    async updateRun(id, patch) {
      const r = runs.find((x) => x.id === id)!
      Object.assign(r, clone(patch))
    },
    async getRun(id) {
      const r = runs.find((x) => x.id === id)
      return r ? clone(r) : null
    },
    async listRuns(f, take) {
      return clone(
        runs
          .filter(
            (r) =>
              (!f.supplier_id || r.supplier_id === f.supplier_id) &&
              (!f.domain || r.domain === f.domain) &&
              (!f.status || f.status.includes(r.status)) &&
              (!f.since || new Date(r.started_at) >= f.since) &&
              (!f.exclude_kinds || !f.exclude_kinds.includes(r.kind))
          )
          .map((r, i) => ({ r, i }))
          .sort(
            (a, b) => b.r.started_at.localeCompare(a.r.started_at) || b.i - a.i
          )
          .map((x) => x.r)
          .slice(0, take)
      )
    },
    async getCheckpoint(s, d) {
      return clone(checkpoints.get(`${s}:${d}`) ?? null)
    },
    async saveCheckpoint(s, d, cp) {
      checkpoints.set(`${s}:${d}`, clone(cp))
    },
    async addEvents(es) {
      events.push(...clone(es))
    },
    async listEvents(s, since) {
      return clone(
        events.filter(
          (e) => e.supplier_id === s && new Date(e.occurred_at) >= since
        )
      )
    },
    async upsertQualityScores(rows) {
      for (const r of rows) scores.set(r.link_id, clone(r))
    },
    async listQualityScores(f) {
      return [...scores.values()]
        .filter(
          (r) =>
            (!f.supplier_id || r.supplier_id === f.supplier_id) &&
            (!f.link_ids || f.link_ids.includes(r.link_id)) &&
            (f.max_score === undefined || (r.score ?? 0) <= f.max_score)
        )
        .slice(f.skip ?? 0, (f.skip ?? 0) + f.take)
    },
  }
}

export function memoryLock(): LockPort & {
  held: Map<string, string>
  failRenewal?: boolean
} {
  const held = new Map<string, string>()
  const lock = {
    held,
    failRenewal: false,
    async acquire(key: string, owner: string) {
      const h = held.get(key)
      if (h && h !== owner) throw new LockContentionError()
      if (h === owner && lock.failRenewal) throw new LockContentionError()
      held.set(key, owner)
    },
    async release(key: string, owner: string) {
      if (held.get(key) === owner) held.delete(key)
    },
  }
  return lock
}

/** Pages of raw records per domain; each item `{ id, ...data }`. */
export type FeedScript = {
  pages: RawRecord[][]
  /** Throw this error when page index `at` is requested. */
  failAt?: { at: number; error: Error }
  checkpoints?: boolean
}

export function rec(
  position: number,
  data: Record<string, unknown>
): RawRecord {
  return { position, data }
}

export class FakeConnector {
  readonly type = "json_feed" as const
  calls: { method: string; cursor?: string; since?: Checkpoint }[] = []
  constructor(
    public feeds: Partial<Record<SyncDomain | "updates", FeedScript>>,
    public caps: Capabilities = { ...ALL_CAPS },
    public onFetch?: () => Promise<void>
  ) {}
  capabilities() {
    return this.caps
  }
  async validateConnection() {
    return { ok: true, capabilities: this.caps }
  }
  private async page(
    d: SyncDomain | "updates",
    cursor?: string
  ): Promise<Page<RawRecord>> {
    await this.onFetch?.()
    const f = this.feeds[d]
    if (!f) throw new ConnectorError("capability_missing", "no feed")
    const i = cursor ? Number(cursor) : 0
    if (f.failAt && f.failAt.at === i) throw f.failAt.error
    const items = f.pages[i] ?? []
    const next = i + 1 < f.pages.length ? String(i + 1) : undefined
    return {
      items,
      next_cursor: next,
      checkpoint:
        f.checkpoints === false
          ? undefined
          : { cursor: next, since: `2026-11-27T00:0${i}:00.000Z`, run_id: "" },
    }
  }
  fetchProducts = async (_ctx: unknown, cursor?: string) => {
    this.calls.push({ method: "products", cursor })
    return this.page("catalogue", cursor)
  }
  fetchProductUpdates = async (_ctx: unknown, since: Checkpoint) => {
    this.calls.push({ method: "updates", cursor: since.cursor, since })
    return this.page("updates", since.cursor)
  }
  fetchStock = async (_ctx: unknown, cursor?: string) => {
    this.calls.push({ method: "stock", cursor })
    return this.page("stock", cursor)
  }
  fetchPrices = async (_ctx: unknown, cursor?: string) => {
    this.calls.push({ method: "prices", cursor })
    return this.page("cost", cursor)
  }
}

/** Raw `{ id, bad? }` → canonical; `bad: "code"` quarantines with that code. */
export const fakeMapper: RecordMapper = {
  product(raw, ctx): MapResult<CanonicalProduct> {
    const d = raw.data as any
    if (d.bad) {
      return {
        ok: false,
        quarantine: {
          supplier_id: ctx.supplier.id,
          external_record_id: d.id,
          position: raw.position,
          errors: [{ code: d.bad, path: "x", message: "synthetic" }],
        },
      }
    }
    return {
      ok: true,
      warnings: [],
      value: {
        supplier_id: ctx.supplier.id,
        external_product_id: d.id,
        content: { "de-DE": { title: d.title ?? `Testprodukt ${d.id}` } },
        attributes: [],
        images: [],
        variants: [
          {
            external_variant_id: `${d.id}-V`,
            sku: `${d.id}-V`.toUpperCase(),
            attributes: [],
            stock_state: "unknown",
          },
        ],
        observed_at: ctx.observed_at,
        run_id: ctx.run_id,
        provenance: {},
      },
    }
  },
  stock(raw, ctx): MapResult<StockObservation> {
    const d = raw.data as any
    if (d.bad) {
      return {
        ok: false,
        quarantine: {
          supplier_id: ctx.supplier.id,
          external_record_id: d.id,
          position: raw.position,
          errors: [{ code: d.bad, path: "quantity", message: "synthetic" }],
        },
      }
    }
    return {
      ok: true,
      warnings: [],
      value: {
        supplier_id: ctx.supplier.id,
        external_variant_id: d.id,
        stock_state: d.state ?? "in_stock",
        quantity: d.qty,
        source_updated_at: d.at,
        observed_at: ctx.observed_at,
        run_id: ctx.run_id,
      },
    }
  },
  cost(raw, ctx): MapResult<CostObservation> {
    const d = raw.data as any
    if (d.bad) {
      return {
        ok: false,
        quarantine: {
          supplier_id: ctx.supplier.id,
          external_record_id: d.id,
          position: raw.position,
          errors: [{ code: d.bad, path: "cost", message: "synthetic" }],
        },
      }
    }
    return {
      ok: true,
      warnings: [],
      value: {
        supplier_id: ctx.supplier.id,
        external_variant_id: d.id,
        cost: { currency: "EUR", amount_minor: String(d.cost ?? 100) },
        cost_includes_vat: false,
        source_updated_at: d.at,
        observed_at: ctx.observed_at,
        run_id: ctx.run_id,
      },
    }
  },
}

/** In-memory stock: last-writer-by-timestamp, like D's ordering rule. */
export class FakeStock {
  levels = new Map<string, { qty: number; at?: string }>()
  calls: { mode: string; complete: boolean; n: number }[] = []
  linked = (id: string) => !id.startsWith("unlinked")
  failNext = false
  stale = 0
  async applyStock(
    _s: string,
    obs: StockObservation[],
    opts: { mode: string; complete_snapshot: boolean }
  ): Promise<ApplyResult[]> {
    this.calls.push({
      mode: opts.mode,
      complete: opts.complete_snapshot,
      n: obs.length,
    })
    if (this.failNext) {
      this.failNext = false
      throw new Error("db down")
    }
    return obs.map((o) => {
      if (!this.linked(o.external_variant_id))
        return {
          external_variant_id: o.external_variant_id,
          outcome: "not_linked",
        }
      const cur = this.levels.get(o.external_variant_id)
      if (cur?.at && o.source_updated_at && o.source_updated_at < cur.at)
        return {
          external_variant_id: o.external_variant_id,
          outcome: "stale_update",
        }
      const qty =
        o.stock_state === "in_stock" ? (o.quantity ?? cur?.qty ?? 0) : 0
      if (cur && cur.qty === qty && cur.at === o.source_updated_at)
        return {
          external_variant_id: o.external_variant_id,
          outcome: "unchanged",
        }
      this.levels.set(o.external_variant_id, { qty, at: o.source_updated_at })
      return { external_variant_id: o.external_variant_id, outcome: "applied" }
    })
  }
  async markStale() {
    return this.stale
  }
}

export class FakeCost {
  costs = new Map<string, string>()
  calls = 0
  async applyCosts(_s: string, obs: CostObservation[]): Promise<ApplyResult[]> {
    this.calls += 1
    return obs.map((o) => {
      if (this.costs.get(o.external_variant_id) === o.cost.amount_minor)
        return {
          external_variant_id: o.external_variant_id,
          outcome: "unchanged",
        }
      const prev = this.costs.get(o.external_variant_id)
      if (prev && Number(o.cost.amount_minor) > Number(prev) * 2)
        return {
          external_variant_id: o.external_variant_id,
          outcome: "pending_review",
        }
      this.costs.set(o.external_variant_id, o.cost.amount_minor)
      return { external_variant_id: o.external_variant_id, outcome: "applied" }
    })
  }
  async markStale() {
    return 0
  }
}

export class FakeCatalogue {
  products = new Map<string, string>()
  calls: { n: number; confirm: boolean }[] = []
  async applyProducts(
    _s: string,
    products: CanonicalProduct[],
    opts: { confirm_updates: boolean }
  ) {
    this.calls.push({ n: products.length, confirm: opts.confirm_updates })
    const counts = {
      applied: 0,
      unchanged: 0,
      needs_confirmation: 0,
      failed: 0,
      conflict: 0,
    }
    for (const p of products) {
      const title = p.content["de-DE"]?.title ?? ""
      const cur = this.products.get(p.external_product_id)
      if (cur === title) counts.unchanged += 1
      else if (cur !== undefined && !opts.confirm_updates)
        counts.needs_confirmation += 1
      else {
        this.products.set(p.external_product_id, title)
        counts.applied += 1
      }
    }
    return {
      catalogue_import_run_id: `cimp_fake${this.calls.length}`,
      status: "completed" as const,
      counts,
      quarantine: [],
    }
  }
}

export class FakeRegistry {
  suppliers = new Map<string, SupplierConfig>()
  attempts: {
    id: string
    domain: SyncDomain
    succeeded: boolean
    health: string
  }[] = []
  constructor(...s: SupplierConfig[]) {
    for (const x of s) this.suppliers.set(x.id, x)
  }
  async getSupplier(id: string) {
    const s = this.suppliers.get(id)
    return s ? JSON.parse(JSON.stringify(s)) : null
  }
  async listSuppliers(f?: { status?: string[] }) {
    return [...this.suppliers.values()].filter(
      (s) => !f?.status || f.status.includes(s.status)
    )
  }
  async createSupplier(input: any) {
    const s = supplierConfig(input)
    this.suppliers.set(s.id, s)
    return s
  }
  async updateSupplier(id: string, input: any) {
    const s = { ...this.suppliers.get(id)!, ...input, id }
    this.suppliers.set(id, s)
    return s
  }
  async setStatus(id: string, status: any) {
    const s = this.suppliers.get(id)!
    s.status = status
    return s
  }
  async recordSyncAttempt(
    id: string,
    domain: SyncDomain,
    a: { attempted_at: Date; succeeded: boolean; health: any }
  ) {
    this.attempts.push({ id, domain, succeeded: a.succeeded, health: a.health })
    const s = this.suppliers.get(id)!
    s.health = a.health
    s.last_attempted_sync_at = {
      ...s.last_attempted_sync_at,
      [domain]: a.attempted_at.toISOString(),
    }
    if (a.succeeded)
      s.last_successful_sync_at = {
        ...s.last_successful_sync_at,
        [domain]: a.attempted_at.toISOString(),
      }
  }
  secretStatus(s: SupplierConfig): Record<string, boolean> {
    const a = s.auth as any
    return a.secret_ref ? { [a.secret_ref]: !!process.env[a.secret_ref] } : {}
  }
}

export type Harness = {
  deps: OrchestratorDeps
  store: ReturnType<typeof memoryStore>
  lock: ReturnType<typeof memoryLock>
  registry: FakeRegistry
  connector: FakeConnector
  stock: FakeStock
  cost: FakeCost
  catalogue: FakeCatalogue
  clock: { t: number }
  ports: SupplierPipelinePorts
}

/**
 * A per-run connector context port for tests: the run's own inputs plus a
 * fixed secret and an HTTP client that is never reached by the fakes.
 */
export function fakeConnectorContext(
  secret = "unused"
): SupplierPipelinePorts["connectorContext"] {
  return (input) => ({
    ...input,
    resolveSecret: () => secret,
    http: {
      get: async () => {
        throw new Error("the fake connector makes no HTTP requests")
      },
    } as any,
  })
}

export function harness(
  supplier: SupplierConfig = supplierConfig(),
  feeds: FakeConnector["feeds"] = {}
): Harness {
  const store = memoryStore()
  const lock = memoryLock()
  const registry = new FakeRegistry(supplier)
  const connector = new FakeConnector(feeds)
  const stock = new FakeStock()
  const cost = new FakeCost()
  const catalogue = new FakeCatalogue()
  const clock = { t: Date.parse("2026-11-27T12:00:00.000Z") }
  const ports = unwiredPorts({
    registry: registry as any,
    connectorFor: () => connector as any,
    mapperFor: () => fakeMapper,
    connectorContext: fakeConnectorContext(),
    stock: stock as any,
    cost: cost as any,
    catalogue: catalogue as any,
  })
  const deps: OrchestratorDeps = {
    ports,
    store,
    lock,
    logger: { info: () => undefined, warn: () => undefined },
    now: () => {
      clock.t += 1000
      return new Date(clock.t)
    },
  }
  return {
    deps,
    store,
    lock,
    registry,
    connector,
    stock,
    cost,
    catalogue,
    clock,
    ports,
  }
}
