import { randomUUID } from "node:crypto"
import { validInputs } from "../../../validation/__fixtures__/inputs"
import type {
  LaunchPackage,
  PublicationEvent,
  StorePrice,
  StoreProfile,
} from "../../types"
import { store as storeFixture } from "../../__fixtures__/inputs"
import type { LaunchDeps } from "../ports"

/**
 * In-memory Medusa and store_launch for the publication unit tests: one
 * product, one store, real publish/package/state/recovery code on top.
 * `world` is "what Medusa shows"; `inputsFor(world)` is what validation
 * would read back from it.
 */

export const NOW = new Date("2026-12-11T12:00:00.000Z")
export const OLD = new Date(NOW.getTime() - 10 * 60 * 1000).toISOString()
export const LINK = "splink_1"
export const PRODUCT = "prod_1"
export const ACTOR = { actor_type: "admin" as const, actor_id: "user_1" }

export type World = {
  status: string
  channels: Set<string>
  prices: Map<string, string>
  /** Channels linked to the product that no live store owns. */
  eligible: boolean
  productExists: boolean
}

export const nl = (variant_id: string, amount: string): StorePrice => ({
  variant_id,
  market: "nl",
  amount,
  currency: "eur",
  tax_inclusive: true,
})

export function inputsFor(world: World) {
  return validInputs({
    prices: [...world.prices].map(([variant_id, amount]) => ({
      variant_id,
      market: "nl" as const,
      price: { currency: "EUR" as const, amount_minor: amount },
      includes_vat: true,
    })),
  })
}

export type Approval = {
  id: string
  subject_type: string
  subject_id: string
  store_id: string | null
  decision: string
  expires_at: Date
  consumed_at: Date | null
  evidence_snapshot_hash: string
}

export function makeHarness(opts: { store?: Partial<StoreProfile> } = {}) {
  const store = storeFixture(opts.store)
  const world: World = {
    status: "draft",
    channels: new Set<string>(),
    prices: new Map([["variant_1", "4840"]]),
    eligible: true,
    productExists: true,
  }
  const events: PublicationEvent[] = []
  const packages: LaunchPackage[] = []
  const approvals = new Map<string, Approval>()
  const states = new Map<string, number>([[LINK, 5]])
  const transitions: any[] = []
  const calls: string[] = []
  const warns: string[] = []
  let seq = 0
  const fail: Record<string, any> = {}
  const guard = (name: string) => {
    calls.push(name)
    if (fail[name]) {
      const e = fail[name]
      if (e.once) delete fail[name]
      throw e.error
    }
  }

  const catalogue = {
    async product(id: string) {
      if (!world.productExists || id !== PRODUCT) return null
      return { status: world.status, channel_ids: [...world.channels] }
    },
    async setStorePrices(_s: StoreProfile, prices: StorePrice[]) {
      guard("setStorePrices")
      for (const p of prices) world.prices.set(p.variant_id, p.amount)
    },
    async removeStorePrices(_s: StoreProfile, ids: string[]) {
      guard("removeStorePrices")
      for (const id of ids) world.prices.delete(id)
    },
    async link(_p: string, ch: string) {
      guard("link")
      world.channels.add(ch)
    },
    async unlink(_p: string, ch: string) {
      guard("unlink")
      world.channels.delete(ch)
    },
    async setStatus(_p: string, status: string) {
      guard("setStatus")
      world.status = status
    },
  }

  const stores = {
    async getStore(id: string) {
      if (id !== store.id) throw new Error("unknown store")
      return store
    },
    async listStores() {
      return [store]
    },
    async insertLaunchPackage(row: any) {
      const p = {
        ...row,
        id: `lpkg_${++seq}`,
        created_at: NOW.toISOString(),
      } as LaunchPackage
      packages.push(p)
      return p
    },
    async getLaunchPackage(id: string) {
      return packages.find((p) => p.id === id) ?? null
    },
    async listLaunchPackages() {
      return packages
    },
    async insertPublicationEvent(row: any) {
      guard("insertPublicationEvent")
      const e: PublicationEvent = {
        ...row,
        id: `pubevt_${++seq}`,
        status: "pending",
        after: null,
        created_at: OLD,
        finished_at: null,
      }
      events.push(e)
      return e
    },
    async finishPublicationEvent(id: string, status: string, after: any) {
      guard("finishPublicationEvent")
      const e = events.find((x) => x.id === id)
      if (!e || e.status !== "pending") return null
      e.status = status as any
      e.after = after
      e.finished_at = NOW.toISOString()
      return e
    },
    async getPublicationEvent(id: string) {
      return events.find((x) => x.id === id) ?? null
    },
    async listPublicationEvents(filter: { status?: string }) {
      return {
        events: events.filter(
          (e) => !filter.status || e.status === filter.status
        ),
        count: events.length,
      }
    },
    async listPendingPublicationEvents(cutoff: Date, limit: number) {
      return events
        .filter(
          (e) => e.status === "pending" && Date.parse(e.created_at) < +cutoff
        )
        .slice(0, limit)
    },
    async latestAppliedEvents(product_id: string) {
      const byStore = new Map<string, PublicationEvent>()
      for (const e of events)
        if (e.product_id === product_id && e.status === "applied")
          byStore.set(e.store_id, e)
      return [...byStore.values()]
    },
  }

  const bindingOk = (a: Approval, b: any, hash: string) =>
    a.subject_type === b.subject_type &&
    a.subject_id === b.subject_id &&
    a.store_id === b.store_id &&
    a.decision === "approved" &&
    !a.consumed_at &&
    a.expires_at > NOW &&
    a.evidence_snapshot_hash === hash

  const lifecycle = {
    async currentState(link_id: string) {
      return states.get(link_id) ?? null
    },
    async recordTransition(t: any) {
      guard("recordTransition")
      transitions.push(t)
      states.set(t.link_id, t.to)
    },
    async requestApproval(input: any) {
      const a: Approval = {
        id: `appr_${++seq}`,
        subject_type: input.subject_type,
        subject_id: input.subject_id,
        store_id: input.store_id ?? null,
        decision: "pending",
        expires_at: new Date(input.expires_at),
        consumed_at: null,
        evidence_snapshot_hash: input.evidence_snapshot_hash,
      }
      approvals.set(a.id, a)
      return a
    },
    async getApproval(id: string) {
      return approvals.get(id) ?? null
    },
    async isApprovalValid(id: string, b: any, hash: string) {
      const a = approvals.get(id)
      return !!a && bindingOk(a, b, hash)
    },
    async listApprovals(filter: { subject_type: string; subject_id: string }) {
      return {
        approvals: [...approvals.values()].filter(
          (a) =>
            a.subject_type === filter.subject_type &&
            a.subject_id === filter.subject_id &&
            a.decision === "approved"
        ),
        count: approvals.size,
      }
    },
    async consumeApproval(id: string, b: any, hashOf: () => Promise<string>) {
      guard("consumeApproval")
      const a = approvals.get(id)
      if (!a || !bindingOk(a, b, await hashOf()))
        throw new Error("approval refused")
      a.consumed_at = NOW
    },
  }

  const lockState = { held: new Map<string, string>(), acquires: 0 }
  const lock = {
    async acquire(key: string, owner: string) {
      lockState.acquires++
      guard("lock.acquire")
      lockState.held.set(key, owner)
    },
    async release(key: string) {
      guard("lock.release")
      lockState.held.delete(key)
    },
  }

  const eligibility = { eligible: true, reasons: [] as string[], run: "vrun_1" }

  const deps = {
    validation: {
      source: {
        async findLink(id: string) {
          return id === LINK ? { product_id: PRODUCT } : null
        },
        async load(id: string) {
          return id === LINK
            ? { link: { product_id: PRODUCT }, now: NOW }
            : null
        },
      },
    },
    stores,
    inspectStore: jest.fn(async (_id: string) => [] as any[]),
    lifecycle,
    catalogue,
    lock,
    logger: {
      info: () => undefined,
      warn: (code: string) => {
        warns.push(code)
      },
    },
    now: () => NOW,
  } as unknown as LaunchDeps

  /** Adds an approved, undecided-by-nobody approval with the given binding. */
  const approve = (
    subject_type: string,
    subject_id: string,
    hash: string,
    patch: Partial<Approval> = {}
  ) => {
    const a: Approval = {
      id: `appr_${randomUUID().slice(0, 6)}`,
      subject_type,
      subject_id,
      store_id: store.id,
      decision: "approved",
      expires_at: new Date(NOW.getTime() + 86_400_000),
      consumed_at: null,
      evidence_snapshot_hash: hash,
      ...patch,
    }
    approvals.set(a.id, a)
    return a
  }

  return {
    store,
    world,
    events,
    packages,
    approvals,
    states,
    transitions,
    calls,
    warns,
    fail,
    lockState,
    eligibility,
    deps,
    approve,
  }
}
