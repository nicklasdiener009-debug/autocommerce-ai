import {
  LockUnavailableError,
  SYNC_LOCK_TTL_SECONDS,
} from "../../../supplier/orchestrator/lock"
import { buildDependencies } from "../../run/dependencies"
import { buildInputs } from "../../run/inputs"
import type { RawValidation } from "../../run/ports"
import {
  readEligibility,
  runValidation,
  validationLockKey,
} from "../../run/run"
import {
  FakeWorld,
  STORE_NL,
  price,
  validRaw,
  withStorePrice,
} from "../../run/__tests__/fakes"
import { checkExpiry, type ExpiryDeps } from "../check"

const LINK = "splink_1"
const ADMIN = { actor_type: "admin" as const, actor_id: "user_1" }
const ACTOR = { actor_type: "system" as const, actor_id: "validation-expiry" }

describe("checkExpiry", () => {
  let w: FakeWorld
  let deps: ExpiryDeps
  /** Every expireRun call that changed a run. */
  let expired: [string, string][]

  const validate = () => runValidation(w.deps, LINK, ADMIN, STORE_NL.id)
  const check = (dry_run = false) =>
    checkExpiry(deps, LINK, { actor: ACTOR, dry_run })
  const retitle = () => void (w.raw!.product!.title = "Neue Tasse")

  beforeEach(async () => {
    w = new FakeWorld()
    // Costs of 100.00, so one basis point is one cent.
    w.raw = validRaw()
    w.raw.supplier!.price_alert_threshold_bp = 2000
    for (const o of w.raw.offers) o.cost_amount_minor = "10000"
    for (const v of w.raw.product!.variants) v.prices = []
    withStorePrice(w.raw, STORE_NL, 484)
    expired = []
    deps = {
      ...w.deps,
      store: {
        latestFinishedRun: w.deps.store.latestFinishedRun,
        latestFinishedRunsByStore: w.deps.store.latestFinishedRunsByStore,
        expireRun: async (id: string, reason: string) => {
          const run = w.runs.find((r) => r.id === id)!
          if (run.expired_at) return false
          Object.assign(run, {
            expired_at: new Date(),
            expired_reason: reason,
            effective_status: "expired",
          })
          expired.push([id, reason])
          return true
        },
      },
    }
    expect((await validate()).transition).toEqual({ from: 4, to: 5 })
    w.transitions = []
    w.loads = 0
  })

  const untouched = () => {
    expect(expired).toEqual([])
    expect(w.transitions).toEqual([])
    expect(w.state).toBe(5)
  }

  it("expires the run and moves 5 to 3 with the run as evidence", async () => {
    retitle()
    expect(await check()).toEqual({
      link_id: LINK,
      run_id: "vrun_1",
      outcome: "expired",
      reasons: ["catalogue_changed"],
      runs: [
        {
          run_id: "vrun_1",
          store_id: STORE_NL.id,
          reasons: ["catalogue_changed"],
        },
      ],
      transition: { from: 5, to: 3 },
    })
    expect(expired).toEqual([["vrun_1", "catalogue_changed"]])
    expect(w.transitions).toEqual([
      {
        link_id: LINK,
        product_id: "prod_1",
        from: 5,
        to: 3,
        actor: ACTOR,
        evidence_ref: "vrun_1",
        rule_version: "validation-v1",
      },
    ])
    expect(w.locks.size).toBe(0)
    // Nothing is left to do.
    expect((await check()).outcome).toBe("unchanged")
    expect(expired).toHaveLength(1)
  })

  it.each<[string, (r: RawValidation) => void]>([
    ["supplier_content_changed", (r) => (r.link.content_hash = "c2")],
    ["catalogue_changed", (r) => (r.product!.description = "Neu")],
    ["prices_changed", (r) => (r.product!.variants[0].prices = [price(490)])],
    ["entered_costs_changed", (r) => (r.cost_inputs[0].value = "501")],
    ["attestations_changed", (r) => (r.attestations[0].decision = "rejected")],
    ["setup_changed", (r) => (r.product!.variants[0].allow_backorder = true)],
    ["setup_changed", (r) => (r.supplier_variants[0].variant_id = null)],
    ["supplier_inactive", (r) => (r.supplier!.status = "paused")],
    ["quarantined", (r) => (r.link.quarantine = ["schema_invalid"])],
    [
      "prices_changed",
      (r) =>
        r.product!.variants[0].prices.push(price(400, { min_quantity: 5 })),
    ],
    ["research_changed", (r) => (r.score!.disqualifiers = [{ code: "x" }])],
    [
      "cost_threshold_changed",
      (r) => (r.supplier!.price_alert_threshold_bp = 2001),
    ],
    ["sellability_changed", (r) => (r.offers[0].stock_state = "out_of_stock")],
    ["supplier_cost_changed", (r) => (r.offers[0].cost_currency = "USD")],
    ["supplier_cost_changed", (r) => (r.offers[0].cost_includes_vat = true)],
  ])("expires for %s alone", async (reason, change) => {
    change(w.raw!)
    const r = await check()
    expect(r).toMatchObject({ outcome: "expired", reasons: [reason] })
    expect(w.runs[0].expired_reason).toBe(reason)
    expect(w.state).toBe(3)
  })

  it("expires for a new rule version", async () => {
    w.runs[0].dependencies!.rule_version = "validation-v0"
    expect((await check()).reasons).toEqual(["rule_version_changed"])
    expect(w.state).toBe(3)
  })

  it("joins several reasons", async () => {
    retitle()
    w.raw!.link.content_hash = "c2"
    await check()
    expect(w.runs[0].expired_reason).toBe(
      "supplier_content_changed,catalogue_changed"
    )
  })

  it.each([
    ["12000", false],
    ["12001", true],
    ["8000", false],
    ["7999", true],
  ])("threshold 20 %%: cost 10000 to %s expires: %s", async (amount, yes) => {
    w.raw!.offers[0].cost_amount_minor = amount
    expect((await check()).outcome).toBe(yes ? "expired" : "unchanged")
    expect(w.state).toBe(yes ? 3 : 5)
  })

  it("never expires unchanged data, however old", async () => {
    w.raw!.now = new Date("2046-01-01T00:00:00.000Z")
    for (const o of w.raw!.offers) {
      o.stock_stale = true
      o.cost_status = "stale"
    }
    expect((await check()).outcome).toBe("unchanged")
    untouched()
  })

  it("does not expire for a pending cost alert or another quantity sync", async () => {
    w.raw!.pending_cost_alert_ids = ["spalert_1"]
    w.raw!.offers[0].stock_observed_at = new Date()
    w.raw!.offers[0].stock_run_id = "run_9"
    expect((await check()).outcome).toBe("unchanged")
    untouched()
  })

  it("expires a deleted link and a deleted product with their own reason", async () => {
    const raw = w.raw!
    w.raw = { ...raw, product: null }
    expect((await check(true)).reasons).toEqual(["product_deleted"])
    w.raw = null
    expect(await check()).toMatchObject({
      outcome: "expired",
      reasons: ["link_deleted"],
      transition: { from: 5, to: 3 },
    })
    expect(w.runs[0].expired_reason).toBe("link_deleted")
  })

  it("never expires on a read error", async () => {
    w.onLoad = () => {
      throw new Error("connection lost")
    }
    await expect(check()).rejects.toThrow("connection lost")
    untouched()
    expect(w.locks.size).toBe(0)
    w.onLoad = null
    retitle()
    expect((await check()).outcome).toBe("expired")
  })

  it("answers 404 for an ID that never existed", async () => {
    Object.assign(w, { runs: [], raw: null, state: null })
    await expect(check()).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    })
  })

  describe("repair", () => {
    it("finishes a check that stopped between its two steps", async () => {
      retitle()
      w.failTransitions = 1
      await expect(check()).rejects.toThrow("process stopped")
      expect(expired).toHaveLength(1)
      expect(w.state).toBe(5)
      // Safe in between: the stale run is refused.
      expect((await readEligibility(w.deps, LINK, STORE_NL.id)).eligible).toBe(
        false
      )

      expect(await check()).toMatchObject({
        outcome: "repaired",
        reasons: [],
        transition: { from: 5, to: 3 },
      })
      expect(w.transitions[0].evidence_ref).toBe("vrun_1")
      expect(expired).toHaveLength(1)
    })

    it("moves state 5 without any run to 3, with the link as evidence", async () => {
      w.runs = []
      expect(await check()).toMatchObject({ run_id: null, outcome: "repaired" })
      expect(w.transitions[0]).toMatchObject({ to: 3, evidence_ref: LINK })
    })

    it("moves state 5 after a run that did not pass to 3", async () => {
      w.runs[0].effective_status = "blocked"
      expect((await check()).outcome).toBe("repaired")
      expect(expired).toEqual([])
      expect(w.state).toBe(3)
    })
  })

  describe("other states", () => {
    it.each([6, 7, 8])("state %s: expires, never moves", async (state) => {
      w.state = state
      expect((await check()).outcome).toBe("unchanged")
      retitle()
      const reported = {
        outcome: "needs_launch_handling",
        transition: null,
      }
      expect(await check()).toMatchObject({
        ...reported,
        reasons: ["catalogue_changed"],
      })
      expect(expired).toHaveLength(1)
      // Still reported while nobody has handled it.
      expect(await check()).toMatchObject({ ...reported, reasons: [] })
      expect(w.state).toBe(state)
    })

    it("state 4 (a run finished, its transition did not): only expires", async () => {
      w.state = 4
      retitle()
      expect(await check()).toMatchObject({
        outcome: "expired",
        transition: null,
      })
      expect(w.state).toBe(4)
    })
  })

  describe("together with validation runs", () => {
    it("does nothing while a run holds the link", async () => {
      retitle()
      w.locks.set(validationLockKey(LINK), "a run")
      expect(await check()).toMatchObject({ outcome: "busy", reasons: [] })
      untouched()
      expect(w.locks.size).toBe(1)
    })

    it("refuses a run that starts during the check; a later run stays valid", async () => {
      retitle()
      let refused: unknown
      w.onLoad = async () => {
        w.onLoad = null
        refused = await validate().catch((e) => e)
      }
      expect((await check()).outcome).toBe("expired")
      expect(refused).toMatchObject({ code: "validation_in_progress" })
      expect(expired.map(([id]) => id)).toEqual(["vrun_1"])

      // New content, confirmed and scored again.
      w.raw!.attestations = validRaw({
        product: w.raw!.product,
      }).attestations
      w.state = 4
      expect((await validate()).run.id).toBe("vrun_2")
      expect((await check()).outcome).toBe("unchanged")
      expect(w.runs[1].expired_at).toBeNull()
    })

    it("never expires a newer run with the old comparison, even after losing the lease", async () => {
      retitle()
      const stale = structuredClone(w.raw!)
      const load = deps.source.load
      deps.source = {
        ...deps.source,
        // So slow that the lease ran out: the title is put back and a whole
        // run fits in before the stale rows arrive.
        load: async () => {
          deps.source.load = load
          w.locks.clear()
          w.raw!.product!.title = "Blaue Tasse"
          expect((await validate()).eligible).toBe(true)
          return stale
        },
      }
      expect((await check()).outcome).toBe("busy")
      expect(w.runs.map((r) => r.expired_at)).toEqual([null, null])
      untouched()
      expect((await readEligibility(w.deps, LINK, STORE_NL.id)).eligible).toBe(
        true
      )
    })

    it("writes nothing when another run took over the lost lease", async () => {
      retitle()
      w.onLoad = () => void w.locks.set(validationLockKey(LINK), "a run")
      expect((await check()).outcome).toBe("busy")
      untouched()
    })

    it("expires once when two checks run at the same time", async () => {
      retitle()
      const r = await Promise.all([check(), check()])
      expect(r.map((x) => x.outcome).sort()).toEqual(["busy", "expired"])
      expect(expired).toHaveLength(1)
      expect(w.transitions).toHaveLength(1)
    })

    it("takes the lease of a run and reports a lock service that is down", async () => {
      const acquire = jest.spyOn(deps.lock, "acquire")
      await check()
      expect(acquire).toHaveBeenCalledWith(
        validationLockKey(LINK),
        expect.any(String),
        SYNC_LOCK_TTL_SECONDS
      )
      w.lockError = new LockUnavailableError()
      await expect(check()).rejects.toBeInstanceOf(LockUnavailableError)
    })

    it("keeps its result when the lock cannot be released", async () => {
      deps.lock = {
        ...deps.lock,
        release: async () => {
          throw new Error("gone")
        },
      }
      expect((await check()).outcome).toBe("unchanged")
    })
  })

  it("dry run: same answer, no lock, nothing written", async () => {
    retitle()
    w.acquired = 0
    w.locks.set(validationLockKey(LINK), "a run")
    expect(await check(true)).toMatchObject({
      outcome: "expired",
      reasons: ["catalogue_changed"],
      transition: { from: 5, to: 3 },
    })
    expect(w.acquired).toBe(0)
    untouched()
  })

  it("compares with exactly what a run would store now", async () => {
    expect(w.runs[0].dependencies).toEqual(
      buildDependencies(buildInputs({ ...w.raw!, store: STORE_NL }, []))
    )
  })
})
