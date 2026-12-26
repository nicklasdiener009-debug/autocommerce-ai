import { Modules } from "@medusajs/framework/utils"
import {
  RecordingExceptionPort,
  EXCEPTION_PORT_KEY,
} from "../../../lib/ops/exception-port"
import {
  GOVERNANCE_PORT_KEY,
  type Authorization,
  type AuthorizeRequest,
  type GovernancePort,
} from "../../../lib/ops/governance-port"
import { PRICING_MODULE } from "../../../modules/pricing"
import { PricingError } from "../../../modules/pricing/errors"
import type { Proposal } from "../../../modules/pricing/service"
import {
  STORE_PRICE_GATEWAY_KEY,
  type StorePriceGateway,
} from "../store-prices"
import {
  COST_SOURCE_KEY,
  type CostSource,
  type DerivedInputs,
} from "../cost-source"
import type { ProposalInputs } from "../../../modules/pricing/rules"
import { NOW, inputs } from "./fixtures"

/** Server-side inputs the fake "derives" (a test sets them). */
export class FakeCostSource implements CostSource {
  inputs: ProposalInputs = inputs()
  observed_at: Date = NOW
  fail: Error | null = null
  calls: { store_id: string; variant_id: string; offer?: string }[] = []
  async derive(
    store: { id: string },
    variant_id: string,
    offer: string | undefined
  ): Promise<DerivedInputs> {
    this.calls.push({ store_id: store.id, variant_id, offer })
    if (this.fail) throw this.fail
    return {
      inputs: {
        ...this.inputs,
        cost_model: {
          ...this.inputs.cost_model,
          store_id: store.id,
          variant_id,
        },
      },
      cost_observed_at: this.observed_at,
    }
  }
}

/** Test doubles for the workflows (FIXTURE, no database, no Medusa). */
export class FakeGovernance implements GovernancePort {
  decision: Authorization["decision"] = "allow"
  calls: AuthorizeRequest[] = []
  confirms: { key: string; status: string }[] = []
  /** Like the real module: an `allow` is stored per key and replayed. */
  allows = new Map<string, Authorization>()
  async authorize(req: AuthorizeRequest): Promise<Authorization> {
    this.calls.push(req)
    const stored = this.allows.get(req.idempotency_key)
    if (stored) return stored
    if (this.decision === "allow") {
      const a: Authorization = {
        decision: "allow",
        policy_version: "fake-v1",
        approval_id: req.approval_id,
      }
      this.allows.set(req.idempotency_key, a)
      return a
    }
    if (this.decision === "deny")
      return {
        decision: "deny",
        policy_version: "fake-v1",
        reasons: ["level_0"],
      }
    return {
      decision: "require_approval",
      policy_version: "fake-v1",
      reasons: ["level_3"],
      approval_request_id: "apr_1",
    }
  }
  async confirm(ref: { idempotency_key: string }, o: { status: string }) {
    this.confirms.push({ key: ref.idempotency_key, status: o.status })
  }
  async isPaused() {
    return false
  }
}

export class FakePrices implements StorePriceGateway {
  prices = new Map<string, number>()
  writes: number[] = []
  failWrite: null | ((key: string, amount: number) => void) = null
  readFail = false
  afterWrite: ((key: string) => void) | null = null
  key = (s: string, v: string, r: string | null) => `${s}|${v}|${r ?? ""}`
  async store(store_id: string) {
    if (store_id === "acstore_missing")
      throw new PricingError("store_not_found", 404, "store not found")
    return { id: store_id, market: "nl", currency: "eur" }
  }
  async read(s: string, v: string, r: string | null) {
    if (this.readFail) throw new PricingError("store_misconfigured", 409, "x")
    return this.prices.get(this.key(s, v, r)) ?? null
  }
  variants = new Set(["variant_1"])
  /** FINAL-03: the stores an alert run covers and their live priced variants. */
  storeList: {
    id: string
    market: string
    currency: string
    sales_channel_id?: string | null
  }[] = []
  priced = new Map<
    string,
    { variant_id: string; region_id: string | null; amount_minor: number }[]
  >()
  listFail = false
  async stores() {
    return this.storeList
  }
  async listPriced(store_id: string) {
    if (this.listFail) throw new PricingError("store_misconfigured", 409, "x")
    return this.priced.get(store_id) ?? []
  }
  async variantExists(v: string) {
    return this.variants.has(v)
  }
  /** Runs between the apply's re-read and its write (a concurrent writer). */
  beforeWrite: ((key: string) => void) | null = null
  async write(
    s: string,
    v: string,
    r: string | null,
    amount: number,
    expected: number
  ) {
    const k = this.key(s, v, r)
    this.beforeWrite?.(k)
    if (this.failWrite) this.failWrite(k, amount)
    // Compare-and-set, as the store_launch conditional UPDATE.
    if (this.prices.get(k) !== expected)
      throw new PricingError("price_changed_since_proposal", 409, "x")
    this.prices.set(k, amount)
    this.writes.push(amount)
    this.afterWrite?.(k)
  }
}

/** In-memory pricing service with the same status rules as the module. */
export class FakePricing {
  proposals = new Map<string, Proposal>()
  history: any[] = []
  alerts: any[] = []
  observations: any[] = []
  links: [string, string][] = []
  snapshots: any[] = []
  private n = 0
  open = (store_id: string, over: Partial<Proposal> = {}): Proposal => {
    const p = {
      id: `pprop_${++this.n}`,
      store_id,
      variant_id: "variant_1",
      region_id: null,
      currency: "eur",
      market: "nl",
      current_minor: 2500,
      proposed_minor: 2700,
      source: "admin",
      reason_code: "test",
      status: "proposed",
      preview: { risk: "medium" } as any,
      // Same as the fake cost source derives, so apply's re-derive matches.
      inputs: inputs(store_id, "variant_1"),
      cost_observed_at: new Date("2026-12-11T11:00:00Z"),
      rollback_of_history_id: null,
      idempotency_key: `k${this.n}`,
      created_by: "user_1",
      created_at: new Date(),
      decided_by: null,
      decided_at: null,
      policy_version: null,
      approval_id: null,
      conflict_minor: null,
      apply_attempt: 0,
      claimed_by: null,
      ...over,
    } as Proposal
    this.proposals.set(p.id, p)
    return p
  }
  async getProposal(store_id: string, id: string) {
    const p = this.proposals.get(id)
    if (!p || p.store_id !== store_id)
      throw new PricingError("not_found", 404, "proposal not found")
    return { ...p }
  }
  private move(
    store_id: string,
    id: string,
    from: string[],
    patch: Partial<Proposal>
  ) {
    const p = this.proposals.get(id)
    if (!p || p.store_id !== store_id)
      throw new PricingError("not_found", 404, "x")
    if (!from.includes(p.status))
      throw new PricingError("proposal_not_open", 409, "x", {
        status: p.status,
      })
    Object.assign(p, patch)
    return { ...p }
  }
  async claimApply(store_id: string, id: string, attempt: number, auth: any) {
    const p = await this.getProposal(store_id, id)
    if (p.status === "applying" && p.apply_attempt === attempt) return p
    if (p.apply_attempt !== attempt)
      throw new PricingError("proposal_not_open", 409, "x", {
        status: p.status,
      })
    return this.move(store_id, id, ["proposed"], {
      status: "applying",
      ...auth,
    })
  }
  async beginAttempt(store_id: string, id: string) {
    const p = this.proposals.get(id)
    if (!p || p.store_id !== store_id)
      throw new PricingError("not_found", 404, "x")
    if (p.status !== "proposed")
      throw new PricingError("proposal_not_open", 409, "x", {
        status: p.status,
      })
    p.apply_attempt += 1
    return p.apply_attempt
  }
  async releaseApply(store_id: string, id: string) {
    const p = this.proposals.get(id)!
    return this.move(store_id, id, ["applying"], {
      status: "proposed",
      apply_attempt: p.apply_attempt + 1,
      claimed_by: null,
      policy_version: null,
      approval_id: null,
    })
  }
  recordFail: Error | null = null
  async markStale(store_id: string, id: string, conflict_minor: number | null) {
    return this.move(store_id, id, ["proposed", "applying"], {
      status: "stale",
      conflict_minor,
    })
  }
  async rejectProposal(store_id: string, id: string, by: string) {
    return this.move(store_id, id, ["proposed"], {
      status: "rejected",
      decided_by: by,
    })
  }
  async recordApplied(input: any) {
    if (this.recordFail) {
      const e = this.recordFail
      this.recordFail = null
      throw e
    }
    const proposal = this.move(
      input.store_id,
      input.proposal_id,
      ["applying"],
      { status: "applied" }
    )
    const history = {
      id: `phist_${this.history.length + 1}`,
      ...input,
      variant_id: proposal.variant_id,
      region_id: proposal.region_id,
    }
    this.history.push(history)
    return { proposal, history }
  }
  async createProposal(input: any) {
    const existing = [...this.proposals.values()].find(
      (p) => p.idempotency_key === input.idempotency_key
    )
    if (existing) return { proposal: existing, created: false }
    const p = this.open(input.store_id, input)
    return { proposal: p, created: true }
  }
  async latestHistory(store_id: string, variant_id: string) {
    return (
      [...this.history]
        .reverse()
        .find((h) => h.store_id === store_id && h.variant_id === variant_id) ??
      null
    )
  }
  async getHistory(store_id: string, id: string) {
    const h = this.history.find((x) => x.id === id && x.store_id === store_id)
    if (!h) throw new PricingError("not_found", 404, "x")
    return h
  }
  async alertSnapshots() {
    return this.snapshots
  }
  /** FINAL-03 store-level inputs, per store. */
  refunds = new Map<string, { orders: number; refunded_orders: number }>()
  shipping = new Map<
    string,
    {
      recent_count: number
      recent_sum_minor: number
      prior_count: number
      prior_sum_minor: number
    }
  >()
  statsFail = false
  refundCalls: [string, string, Date, Date | null | undefined][] = []
  async refundRateStats(
    store_id: string,
    sales_channel_id: string,
    since: Date,
    until?: Date | null
  ) {
    this.refundCalls.push([store_id, sales_channel_id, since, until])
    if (this.statsFail) throw new Error("db down")
    return this.refunds.get(store_id) ?? { orders: 0, refunded_orders: 0 }
  }
  async shippingStats(store_id: string) {
    if (this.statsFail) throw new Error("db down")
    return (
      this.shipping.get(store_id) ?? {
        recent_count: 0,
        recent_sum_minor: 0,
        prior_count: 0,
        prior_sum_minor: 0,
      }
    )
  }
  async listAlerts(f: {
    store_id: string
    status?: string
    limit?: number
    offset?: number
  }) {
    const rows = this.alerts.filter(
      (a) => a.store_id === f.store_id && (!f.status || a.status === f.status)
    )
    const offset = f.offset ?? 0
    // mirrors PricingService limitOf: default 50, capped at 200
    const limit =
      Number.isSafeInteger(f.limit) && (f.limit as number) > 0
        ? Math.min(f.limit as number, 200)
        : 50
    return rows.slice(offset, offset + limit)
  }
  async raiseAlert(input: any) {
    const open = this.alerts.find(
      (a) => a.dedupe_key === input.dedupe_key && a.status === "open"
    )
    if (open) return { alert: open, created: false }
    const alert = {
      id: `palert_${this.alerts.length + 1}`,
      status: "open",
      exception_id: null,
      ...input,
    }
    this.alerts.push(alert)
    return { alert, created: true }
  }
  async linkAlertException(id: string, exc: string) {
    this.links.push([id, exc])
    const a = this.alerts.find((x) => x.id === id)
    a.exception_id = exc
  }
  async resolveAlerts(key: any, still: string[]) {
    let n = 0
    for (const a of this.alerts)
      if (
        a.store_id === key.store_id &&
        a.variant_id === key.variant_id &&
        a.status === "open" &&
        !still.includes(a.kind)
      ) {
        a.status = "resolved"
        n++
      }
    return n
  }
  async recordObservations(_s: string, source: any, rows: any[]) {
    this.observations.push(...rows.map((r) => ({ ...r, source })))
    return rows.length
  }
}

/** A container with the fakes and an in-process lock. */
export function container(over: Record<string, unknown> = {}) {
  const governance = new FakeGovernance()
  const prices = new FakePrices()
  const pricing = new FakePricing()
  const exceptions = new RecordingExceptionPort()
  const costs = new FakeCostSource()
  const held = new Map<string, Promise<unknown>>()
  const locking = {
    lockBusy: false,
    async execute<T>(key: string, job: () => Promise<T>) {
      if (locking.lockBusy) throw new Error("timeout")
      while (held.has(key)) await held.get(key)!.catch(() => undefined)
      const run = job()
      held.set(key, run)
      try {
        return await run
      } finally {
        held.delete(key)
      }
    },
  }
  const logs: string[] = []
  const registry: Record<string, unknown> = {
    [GOVERNANCE_PORT_KEY]: governance,
    [STORE_PRICE_GATEWAY_KEY]: prices,
    [PRICING_MODULE]: pricing,
    [EXCEPTION_PORT_KEY]: exceptions,
    [COST_SOURCE_KEY]: costs,
    [Modules.LOCKING]: locking,
    logger: {
      warn: (m: string) => logs.push(m),
      info: (m: string) => logs.push(m),
      error: (m: string) => logs.push(m),
    },
    ...over,
  }
  const c = {
    resolve(key: string) {
      if (!(key in registry)) throw new Error(`not registered: ${key}`)
      return registry[key]
    },
  }
  return {
    c,
    governance,
    prices,
    pricing,
    exceptions,
    costs,
    locking,
    logs,
    registry,
  }
}
