import { parseValidationArgs } from "../../../../scripts/validation-run"
import { LockUnavailableError } from "../../../supplier/orchestrator/lock"
import type { ValidationDependencies } from "../../types"
import { buildInputs } from "../inputs"
import {
  addAttestation,
  addCostInput,
  notChecked,
  readEligibility,
  runValidation,
  validationLockKey,
} from "../run"
import {
  FakeWorld,
  STORE_NL,
  attested,
  translate,
  withStorePrice,
} from "./fakes"

const LINK = "splink_1"
const ACTOR = { actor_type: "admin" as const, actor_id: "user_1" }

describe("runValidation", () => {
  let w: FakeWorld
  beforeEach(() => {
    w = new FakeWorld()
    withStorePrice(w.raw!, STORE_NL, 48.4)
  })
  const run = () => runValidation(w.deps, LINK, ACTOR, STORE_NL.id)
  const read = () => readEligibility(w.deps, LINK, STORE_NL.id)
  const breakProduct = () => {
    w.raw!.supplier!.status = "paused"
  }

  it("moves an eligible link from 4 to 5 with the run as evidence", async () => {
    const r = await run()
    expect(r).toMatchObject({
      eligible: true,
      reason: null,
      transition: { from: 4, to: 5 },
      lifecycle_state: 5,
      rerun_required: false,
    })
    expect(r.run.status).toBe("passed_with_warnings")
    expect(w.transitions).toEqual([
      {
        link_id: LINK,
        product_id: "prod_1",
        from: 4,
        to: 5,
        actor: ACTOR,
        evidence_ref: r.run.id,
        rule_version: "validation-v1",
      },
    ])
    expect(await read()).toMatchObject({
      eligible: true,
      reasons: [],
      rerun_required: false,
    })
    expect(w.locks.size).toBe(0)
  })

  it("keeps state 4 when a check fails", async () => {
    breakProduct()
    expect(await run()).toMatchObject({ eligible: false, transition: null })
    expect(w.state).toBe(4)
  })

  it("keeps state 5 when still eligible, and moves to 3 when not", async () => {
    await run()
    expect((await run()).transition).toBeNull()
    expect(w.state).toBe(5)
    breakProduct()
    const r = await run()
    expect(r.transition).toEqual({ from: 5, to: 3 })
    expect(w.transitions[1].evidence_ref).toBe(r.run.id)
  })

  it.each([6, 7])(
    "validates a launched link in state %s for a store without moving it",
    async (state) => {
      w.state = state
      const r = await run()
      expect(r.transition).toBeNull()
      expect(r.eligible).toBe(true)
      expect(w.state).toBe(state)
      expect(w.transitions).toEqual([])
    }
  )

  it("refuses a launched link without a store", async () => {
    w.state = 7
    await expect(
      runValidation(w.deps, LINK, ACTOR, null)
    ).rejects.toMatchObject({ code: "gate_not_met", status: 409 })
    expect(w.runs).toEqual([])
  })

  it.each([null, 1, 2, 3, 8])(
    "refuses a link in state %s and writes nothing",
    async (state) => {
      w.state = state
      await expect(run()).rejects.toMatchObject({
        code: "gate_not_met",
        status: 409,
      })
      expect(w.runs).toEqual([])
      expect(w.locks.size).toBe(0)
    }
  )

  it("answers 404 for an unknown link", async () => {
    w.raw = null
    await expect(run()).rejects.toMatchObject({ status: 404 })
  })

  it("is one at a time per link", async () => {
    w.locks.set(validationLockKey(LINK), "somebody")
    await expect(run()).rejects.toMatchObject({
      code: "validation_in_progress",
      status: 423,
    })
    expect(w.runs).toEqual([])
    expect(w.locks.size).toBe(1)
    w.lockError = new LockUnavailableError()
    await expect(run()).rejects.toMatchObject({ status: 503 })
  })

  it("does not finish when the lock was lost during the image checks", async () => {
    w.deps.checkImages = async () => {
      w.locks.set(validationLockKey(LINK), "somebody")
      return []
    }
    await expect(run()).rejects.toMatchObject({ status: 423 })
    expect(w.runs[0].finished_at).toBeNull()
    expect(w.transitions).toEqual([])
    // The new holder keeps its lock.
    expect(w.locks.get(validationLockKey(LINK))).toBe("somebody")
  })

  it("cannot finish after a later run has started", async () => {
    w.onLoad = async (n) => {
      if (n !== 2) return
      // The lease ran out and a whole run fits in.
      w.locks.clear()
      expect((await run()).transition).toEqual({ from: 4, to: 5 })
      w.locks.set(validationLockKey(LINK), "somebody")
    }
    await expect(run()).rejects.toMatchObject({
      code: "run_superseded",
      status: 409,
    })
    expect(w.runs.map((r) => r.finished_at !== null)).toEqual([false, true])
    expect(w.transitions).toHaveLength(1)
    expect(w.locks.get(validationLockKey(LINK))).toBe("somebody")
  })

  it("treats an image without an answer as not checked", async () => {
    w.deps.checkImages = async () => []
    const r = await run()
    expect(r.eligible).toBe(false)
    expect(
      w.runs[0].results.find((x) => x.check_id === "images.valid")!.status
    ).toBe("blocked")
  })

  it("keeps a refusal whose stored URL was cleaned, without touching the hash", async () => {
    const before = buildInputs(w.raw!, []).catalogue_hash
    w.deps.checkImages = async (urls) =>
      urls.map(() => ({
        ...notChecked("https://img.example.test/"),
        outcome: "unsafe" as const,
      }))
    const r = await run()
    expect(r.reason).toBeNull()
    expect(
      w.runs[0].results.find((x) => x.check_id === "images.valid")!.status
    ).toBe("failed")
    expect(r.run.dependencies).toMatchObject({ catalogue_hash: before })
  })

  it("stays failed when a later decision confirms other content", async () => {
    const rows = w.raw!.attestations
    rows[0].decision = "rejected"
    rows.push({
      ...rows[0],
      id: "vatt_later",
      decision: "confirmed",
      catalogue_hash: "other-content",
      decided_at: new Date(rows[0].decided_at.getTime() + 60_000),
    })
    expect((await run()).run.status).toBe("failed")
    expect((await read()).attestations.map((a) => a.current)).toEqual([
      true,
      true,
      true,
      false,
    ])
  })

  it("stores dependencies that can be trusted with every passing run", async () => {
    // One variant out of stock is a warning, so the run still passes.
    w.raw!.offers[1].stock_state = "out_of_stock"
    const r = await run()
    expect(r.eligible).toBe(true)
    const d = r.run.dependencies as ValidationDependencies
    expect(d.rule_version).toBe(r.run.rule_version)
    expect(d.link_content_hash).toBe("c1")
    expect(d.research_disqualified).toBe(false)
    expect(d.sellable).toEqual({ ext_1: true, ext_2: false })
    const cost = { currency: "EUR", amount_minor: "1500", includes_vat: false }
    expect(d.costs).toEqual({ ext_1: cost, ext_2: cost })
  })

  it.each<[string, (w: FakeWorld) => void]>([
    ["no supplier variants", (x) => (x.raw!.supplier_variants = [])],
    [
      "nothing in stock",
      (x) => x.raw!.offers.forEach((o) => (o.stock_state = "out_of_stock")),
    ],
    ["no research score", (x) => (x.raw!.score = null)],
    [
      "a disqualifier",
      (x) => (x.raw!.score!.disqualifiers = [{ code: "restricted" }]),
    ],
    ["no content hash", (x) => (x.raw!.link.content_hash = null)],
    ["a missing cost", (x) => (x.raw!.offers[1].cost_amount_minor = null)],
    ["a negative cost", (x) => (x.raw!.offers[1].cost_amount_minor = "-1")],
    ["a cost in USD", (x) => (x.raw!.offers[1].cost_currency = "USD")],
  ])("never passes with %s, which storage refuses", async (_, change) => {
    change(w)
    expect(await run()).toMatchObject({ eligible: false, transition: null })
  })

  describe("data that changes during the run", () => {
    const changeOnSecondLoad = (change: () => void) => {
      w.onLoad = (n) => {
        if (n === 2) change()
      }
    }
    it("ends blocked without a transition and says why", async () => {
      changeOnSecondLoad(() => (w.raw!.product!.title = "Neue Tasse"))
      const r = await run()
      expect(r).toMatchObject({
        eligible: false,
        reason: "inputs_changed",
        transition: null,
        lifecycle_state: 4,
        rerun_required: true,
      })
      expect(w.runs[0].status).toBe("blocked")
      expect(w.runs[0].results).toEqual([
        expect.objectContaining({
          check_id: "readiness.all_mandatory",
          details: { reason: "inputs_changed" },
        }),
      ])
      expect(w.transitions).toEqual([])
    })
    it("ends blocked when somebody moves the link", async () => {
      changeOnSecondLoad(() => (w.state = 3))
      expect(await run()).toMatchObject({
        eligible: false,
        reason: "state_changed",
        transition: null,
        lifecycle_state: 3,
        rerun_required: true,
        run: { status: "blocked" },
      })
      expect(w.runs[0].results[0].details).toEqual({ reason: "state_changed" })
      expect(w.transitions).toEqual([])
    })
    it("passes when only a supplier sync ran", async () => {
      changeOnSecondLoad(() => {
        w.raw!.link.last_result = "no_change"
        w.raw!.link.last_run_id = "run_9"
        for (const o of w.raw!.offers) o.stock_run_id = "run_9"
      })
      expect(await run()).toMatchObject({
        reason: null,
        transition: { from: 4, to: 5 },
      })
    })
    it("ends blocked when the link disappears", async () => {
      changeOnSecondLoad(() => (w.raw = null))
      expect((await run()).reason).toBe("inputs_changed")
    })
    it("leaves state 5 visibly not eligible, and the next run repairs it", async () => {
      await run()
      w.loads = 0
      changeOnSecondLoad(breakProduct)
      expect(await run()).toMatchObject({
        transition: null,
        lifecycle_state: 5,
        rerun_required: true,
      })
      expect(await read()).toMatchObject({
        eligible: false,
        reasons: expect.arrayContaining(["run_blocked"]),
        rerun_required: true,
      })
      expect((await run()).transition).toEqual({ from: 5, to: 3 })
    })
  })

  describe("a crash between finishing and the transition", () => {
    it("is repaired from state 4", async () => {
      w.failTransitions = 1
      await expect(run()).rejects.toThrow("process stopped")
      expect(w.state).toBe(4)
      expect(await read()).toMatchObject({
        eligible: true,
        rerun_required: true,
      })
      expect((await run()).transition).toEqual({ from: 4, to: 5 })
      expect((await read()).rerun_required).toBe(false)
    })
    it("is repaired from state 5", async () => {
      await run()
      breakProduct()
      w.failTransitions = 1
      await expect(run()).rejects.toThrow("process stopped")
      expect(w.state).toBe(5)
      expect(await read()).toMatchObject({
        eligible: false,
        reasons: ["run_failed"],
        rerun_required: true,
      })
      expect((await run()).transition).toEqual({ from: 5, to: 3 })
    })
  })

  describe("readEligibility", () => {
    it("has no run at first", async () => {
      expect(await read()).toMatchObject({
        latest_run: null,
        effective_status: null,
        eligible: false,
        reasons: ["no_finished_run"],
        rerun_required: false,
      })
    })
    it("names what changed, and an expired run", async () => {
      await run()
      w.raw!.product!.title = "Neue Tasse"
      expect(await read()).toMatchObject({
        eligible: false,
        reasons: ["catalogue_changed"],
        rerun_required: true,
      })
      w.runs[0].effective_status = "expired"
      expect((await read()).reasons).toEqual(["run_expired"])
    })
    it("shows a pending cost alert as a warning only", async () => {
      await run()
      w.raw!.pending_cost_alert_ids = ["spalert_1"]
      expect(await read()).toMatchObject({
        eligible: true,
        warnings: ["pending_cost_alert"],
      })
    })
    it.each([null, 1, 2, 3])("is never eligible in state %s", async (state) => {
      await run()
      w.state = state
      expect(await read()).toMatchObject({
        eligible: false,
        reasons: ["state_below_evaluated"],
        rerun_required: false,
      })
    })
    it("shows the current attestations and the 20 latest older ones", async () => {
      const [old] = w.raw!.attestations
      for (let n = 0; n < 25; n++)
        w.raw!.attestations.unshift({
          ...old,
          id: `vatt_old_${n}`,
          catalogue_hash: `old_${n}`,
          decided_at: new Date(old.decided_at.getTime() + n),
        })
      const { attestations } = await read()
      expect(attestations.map((a) => a.current)).toEqual([
        ...Array(3).fill(true),
        ...Array(20).fill(false),
      ])
      expect(attestations[3].id).toBe("vatt_old_24")
      expect(attestations[22].id).toBe("vatt_old_5")
    })
    it("marks attestations for older content", async () => {
      w.raw!.attestations = attested(w.raw!, ["safety"])
      expect((await read()).attestations[0].current).toBe(true)
      translate(w.raw!, "nl-NL", "prod_1", { title: "Andere mok" })
      expect((await read()).attestations[0].current).toBe(false)
    })
    it("answers 404 for an unknown link", async () => {
      w.raw = null
      await expect(read()).rejects.toMatchObject({ status: 404 })
    })
  })

  describe("admin entries", () => {
    const attest = (catalogue_hash: string) =>
      addAttestation(
        w.deps,
        {
          link_id: LINK,
          kind: "safety",
          decision: "confirmed",
          reason_code: "evidence_reviewed",
          catalogue_hash,
        },
        "user_1"
      )
    it("stores an attestation for the content the admin saw", async () => {
      const { catalogue_hash } = buildInputs(w.raw!, [])
      await attest(catalogue_hash)
      expect(w.attestations).toEqual([
        expect.objectContaining({ catalogue_hash, decided_by: "user_1" }),
      ])
    })
    it("refuses an outdated hash and an unknown link", async () => {
      const { catalogue_hash } = buildInputs(w.raw!, [])
      w.raw!.product!.title = "Neue Tasse"
      await expect(attest(catalogue_hash)).rejects.toMatchObject({
        code: "catalogue_hash_outdated",
        status: 409,
      })
      w.raw = null
      await expect(attest(catalogue_hash)).rejects.toMatchObject({
        status: 404,
      })
      expect(w.attestations).toEqual([])
    })
    it("stores a cost input only for a known link", async () => {
      const cost = {
        link_id: LINK,
        market: "nl" as const,
        kind: "shipping_cost_minor" as const,
        value: "495",
      }
      await addCostInput(w.deps, cost, "user_1")
      expect(w.costInputs).toEqual([{ ...cost, entered_by: "user_1" }])
      w.raw = null
      await expect(addCostInput(w.deps, cost, "u")).rejects.toMatchObject({
        status: 404,
      })
      await addCostInput(
        w.deps,
        { link_id: null, market: "nl", kind: "payment_fee_bp", value: "150" },
        "user_1"
      )
      expect(w.costInputs).toHaveLength(2)
    })
  })
})

describe("validation:run arguments", () => {
  it("takes exactly one link ID and one store ID", () => {
    expect(parseValidationArgs(["splink_1", "acstore_1"])).toEqual({
      link_id: "splink_1",
      store_id: "acstore_1",
    })
    for (const a of [
      [],
      ["splink_1"],
      ["a", "b", "c"],
      ["bad id", "acstore_1"],
      ["splink_1", "attest=safety"],
    ])
      expect(() => parseValidationArgs(a)).toThrow(/usage/)
  })
})
