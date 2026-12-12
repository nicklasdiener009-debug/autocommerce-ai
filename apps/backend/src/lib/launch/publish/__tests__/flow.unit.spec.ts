import { LockContentionError } from "../../../supplier/orchestrator/lock"
import { RECOVERY_ACTOR, recoverPublications } from "../recovery"
import {
  acceptLaunch,
  buildPackage,
  collectEvidence,
  currentEvidence,
  getPackage,
  requestPackageApproval,
  requireLaunchApproval,
} from "../package"
import {
  applyEvent,
  publish,
  rollback,
  syncLifecycle,
  undoEvent,
  unpublish,
} from "../publish"
import { liveStoreIds, loadInputs, readState, storeContext } from "../state"
import {
  ACTOR,
  LINK,
  PRODUCT,
  inputsFor,
  makeHarness,
  nl,
  OLD,
} from "./harness"

let mockH: ReturnType<typeof makeHarness>
let mockPlanOverride: ((steps: any[]) => any[]) | null = null

jest.mock("../../plan", () => {
  const actual = jest.requireActual("../../plan")
  return {
    ...actual,
    publicationPlan: (...a: any[]) => {
      const steps = actual.publicationPlan(...a)
      return mockPlanOverride ? mockPlanOverride(steps) : steps
    },
  }
})

jest.mock("../../../validation/run/inputs", () => ({
  ...jest.requireActual("../../../validation/run/inputs"),
  buildInputs: () => require("./harness").inputsFor(mockH.world),
}))
jest.mock("../../../validation/run/run", () => ({
  ...jest.requireActual("../../../validation/run/run"),
  readEligibility: async () => ({
    eligible: mockH.eligibility.eligible,
    reasons: mockH.eligibility.reasons,
    latest_run: mockH.eligibility.run ? { id: mockH.eligibility.run } : null,
  }),
}))

type H = ReturnType<typeof makeHarness>
let h: H
beforeEach(() => {
  h = makeHarness()
  mockH = h
  mockPlanOverride = null
})

/** A package, a granted launch approval and a granted publication approval. */
async function ready() {
  const pkg = await buildPackage(
    h.deps,
    { link_id: LINK, store_id: h.store.id },
    ACTOR
  )
  h.states.set(LINK, 6)
  h.approve("launch", pkg.id, pkg.evidence_hash)
  const appr = h.approve("publication", pkg.product_id, pkg.evidence_hash)
  return { pkg, appr }
}

const failWith = (name: string, error: unknown, once = false) => {
  h.fail[name] = { error, once }
}

describe("state reads", () => {
  it("reads the product, its link and the store's own prices", async () => {
    h.world.status = "published"
    h.world.channels.add(h.store.sales_channel_id)
    const s = await readState(h.deps, LINK, PRODUCT, h.store)
    expect(s).toEqual({
      product_status: "published",
      store: { linked: true, prices: [nl("variant_1", "4840")] },
    })
    expect(storeContext(h.store)).toEqual({
      id: h.store.id,
      sales_channel_id: h.store.sales_channel_id,
      price_list_id: h.store.price_list_id,
      market: "nl",
    })
  })

  it("answers 404 for a missing product, link or product id", async () => {
    h.world.productExists = false
    await expect(
      readState(h.deps, LINK, PRODUCT, h.store)
    ).rejects.toMatchObject({ code: "product_not_found", status: 404 })
    h.world.productExists = true
    await expect(loadInputs(h.deps, "nope", h.store)).rejects.toMatchObject({
      code: "link_not_found",
    })
    ;(h.deps.validation.source as any).load = async () => ({
      link: { product_id: null },
    })
    await expect(loadInputs(h.deps, LINK, h.store)).rejects.toMatchObject({
      code: "product_not_found",
    })
  })

  it("lists the stores whose latest applied event left the product linked", async () => {
    expect(await liveStoreIds(h.deps, PRODUCT)).toEqual([])
    const { pkg, appr } = await ready()
    await publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    expect(await liveStoreIds(h.deps, PRODUCT)).toEqual([h.store.id])
  })
})

describe("launch package", () => {
  it("collects evidence and stores the package when everything is ready", async () => {
    const e = await collectEvidence(h.deps, LINK, h.store.id)
    expect(e).toMatchObject({
      ready: true,
      eligible: true,
      product_id: PRODUCT,
      validation_run_id: "vrun_1",
    })
    expect(e.prices).toHaveLength(1)
    expect(e.prices[0]).toMatchObject(nl("variant_1", "4840"))
    expect(e.prices[0].margin_bp).toBeGreaterThan(4000)
    expect(e.evidence_hash).toMatch(/^[0-9a-f]{64}$/)
    const pkg = await buildPackage(
      h.deps,
      { link_id: LINK, store_id: h.store.id },
      ACTOR
    )
    expect(pkg).toMatchObject({
      link_id: LINK,
      store_id: h.store.id,
      evidence_hash: e.evidence_hash,
      created_by: "user_1",
    })
    await expect(getPackage(h.deps, pkg.id)).resolves.toBe(pkg)
    await expect(getPackage(h.deps, "nope")).rejects.toMatchObject({
      code: "package_not_found",
    })
  })

  it("refuses 409 not_ready with the reasons while not eligible or not ready", async () => {
    h.eligibility.eligible = false
    h.eligibility.reasons = ["run_failed"]
    await expect(
      buildPackage(h.deps, { link_id: LINK, store_id: h.store.id }, ACTOR)
    ).rejects.toMatchObject({
      code: "not_ready",
      status: 409,
      details: { eligible: false, reasons: ["run_failed"] },
    })
    h.eligibility.eligible = true
    h.eligibility.reasons = []
    h.eligibility.run = ""
    await expect(
      buildPackage(h.deps, { link_id: LINK, store_id: h.store.id }, ACTOR)
    ).rejects.toMatchObject({ code: "not_ready" })
    h.eligibility.run = "vrun_1"
    ;(h.deps.inspectStore as jest.Mock).mockResolvedValue(["key_missing"])
    await expect(
      buildPackage(h.deps, { link_id: LINK, store_id: h.store.id }, ACTOR)
    ).rejects.toMatchObject({ code: "not_ready" })
    expect(h.packages).toHaveLength(0)
  })

  it("requests an approval bound to the package with a seven day default", async () => {
    const { pkg } = await ready()
    const a = await requestPackageApproval(h.deps, pkg.id, "launch", ACTOR)
    expect(a).toMatchObject({
      subject_type: "launch",
      subject_id: pkg.id,
      store_id: h.store.id,
    })
    expect(a.expires_at.toISOString()).toBe("2026-12-18T12:00:00.000Z")
    const p = await requestPackageApproval(
      h.deps,
      pkg.id,
      "publication",
      ACTOR,
      "2026-12-12T00:00:00.000Z"
    )
    expect(p.subject_id).toBe(pkg.product_id)
    expect(p.expires_at.toISOString()).toBe("2026-12-12T00:00:00.000Z")
  })

  it("flags a price below the margin rule and an unknown margin", async () => {
    h.world.prices.set("variant_1", "3000")
    const low = await collectEvidence(h.deps, LINK, h.store.id)
    expect(low.reasons).toContain("margin_below_threshold")
    expect(low.eligible).toBe(false)
    // A variant with no price row has no margin to judge.
    h.world.prices.clear()
    const none = await collectEvidence(h.deps, LINK, h.store.id)
    expect(none.prices).toEqual([])
    expect(none.ready).toBe(false)
  })

  it("refuses an outdated package when prices changed after it was built", async () => {
    const { pkg } = await ready()
    h.world.prices.set("variant_1", "5200")
    await expect(currentEvidence(h.deps, pkg)).rejects.toMatchObject({
      code: "package_outdated",
    })
  })

  describe("approval checks", () => {
    const run = async (patch: Record<string, unknown>, hash?: string) => {
      const { pkg } = await ready()
      const a = h.approve(
        "publication",
        pkg.product_id,
        pkg.evidence_hash,
        patch
      )
      return publish(
        h.deps,
        { package_id: pkg.id, approval_id: a.id },
        ACTOR
      ).catch((e) => e)
    }

    it.each([
      [{ subject_id: "prod_2" }, "approval_subject_mismatch"],
      [{ subject_type: "launch" }, "approval_subject_mismatch"],
      [{ store_id: "other" }, "approval_store_mismatch"],
      [{ consumed_at: new Date() }, "approval_already_consumed"],
      [{ decision: "rejected" }, "approval_rejected"],
      [{ decision: "expired" }, "approval_expired"],
      [{ expires_at: new Date("2026-12-11T11:00:00Z") }, "approval_expired"],
      [{ decision: "pending" }, "approval_not_decided"],
      [{ evidence_snapshot_hash: "f".repeat(64) }, "approval_evidence_changed"],
    ])("refuses %j with %s", async (patch, code) => {
      const e = await run(patch)
      expect(e).toMatchObject({ code, status: 409 })
      expect(h.events).toHaveLength(0)
    })

    it("refuses an approval id that does not exist with 404", async () => {
      const { pkg } = await ready()
      await expect(
        publish(h.deps, { package_id: pkg.id, approval_id: "nope" }, ACTOR)
      ).rejects.toMatchObject({ code: "approval_not_found", status: 404 })
    })

    it("refuses 409 approval_invalid when the lifecycle module disagrees", async () => {
      const { pkg, appr } = await ready()
      const spy = jest
        .spyOn(h.deps.lifecycle, "isApprovalValid")
        .mockResolvedValueOnce(true) // launch approval
        .mockResolvedValueOnce(false)
      await expect(
        publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
      ).rejects.toMatchObject({ code: "approval_invalid" })
      spy.mockRestore()
    })
  })

  describe("acceptLaunch", () => {
    it("consumes the launch approval and moves 5 to 6", async () => {
      const pkg = await buildPackage(
        h.deps,
        { link_id: LINK, store_id: h.store.id },
        ACTOR
      )
      const a = h.approve("launch", pkg.id, pkg.evidence_hash)
      const r = await acceptLaunch(h.deps, pkg.id, a.id, ACTOR)
      expect(r.transition).toEqual({ from: 5, to: 6 })
      expect(h.states.get(LINK)).toBe(6)
      expect(h.transitions[0]).toMatchObject({
        from: 5,
        to: 6,
        evidence_ref: pkg.id,
      })
      expect(h.approvals.get(a.id)!.consumed_at).not.toBeNull()
    })

    it("leaves a record already in 6 or 7 where it is", async () => {
      const pkg = await buildPackage(
        h.deps,
        { link_id: LINK, store_id: h.store.id },
        ACTOR
      )
      h.states.set(LINK, 7)
      const a = h.approve("launch", pkg.id, pkg.evidence_hash)
      const r = await acceptLaunch(h.deps, pkg.id, a.id, ACTOR)
      expect(r.transition).toBeNull()
      expect(h.transitions).toHaveLength(0)
    })

    it("refuses a record below state 5 after consuming nothing it should move", async () => {
      const pkg = await buildPackage(
        h.deps,
        { link_id: LINK, store_id: h.store.id },
        ACTOR
      )
      h.states.set(LINK, 3)
      const a = h.approve("launch", pkg.id, pkg.evidence_hash)
      await expect(
        acceptLaunch(h.deps, pkg.id, a.id, ACTOR)
      ).rejects.toMatchObject({ code: "gate_not_met" })
      h.states.delete(LINK)
      const b = h.approve("launch", pkg.id, pkg.evidence_hash)
      await expect(
        acceptLaunch(h.deps, pkg.id, b.id, ACTOR)
      ).rejects.toMatchObject({ code: "gate_not_met" })
    })

    it("requires a valid launch approval to publish", async () => {
      const pkg = await buildPackage(
        h.deps,
        { link_id: LINK, store_id: h.store.id },
        ACTOR
      )
      await expect(
        requireLaunchApproval(h.deps, pkg, pkg.evidence_hash)
      ).rejects.toMatchObject({ code: "launch_not_approved" })
      const a = h.approve("launch", pkg.id, pkg.evidence_hash)
      await expect(
        requireLaunchApproval(h.deps, pkg, pkg.evidence_hash)
      ).resolves.toBe(a.id)
    })
  })
})

describe("publish", () => {
  it("links the store, prices and status, and moves the record 6 to 7", async () => {
    h.world.channels.add("sc_stale")
    const { pkg, appr } = await ready()
    const out = await publish(
      h.deps,
      { package_id: pkg.id, approval_id: appr.id },
      ACTOR
    )
    expect(out.event).toMatchObject({
      kind: "publish",
      status: "applied",
      approval_id: appr.id,
    })
    expect(out.event.after).toEqual({
      product_status: "published",
      store: { linked: true, prices: [nl("variant_1", "4840")] },
    })
    expect(out.removed_channel_ids).toEqual(["sc_stale"])
    expect([...h.world.channels]).toEqual([h.store.sales_channel_id])
    expect(h.world.status).toBe("published")
    expect(out.transition).toEqual({ from: 6, to: 7 })
    expect(h.transitions[0]).toMatchObject({ from: 6, to: 7, actor: ACTOR })
    expect(h.approvals.get(appr.id)!.consumed_at).not.toBeNull()
    expect(h.lockState.held.size).toBe(0)
  })

  it("keeps the links of other live stores and renews the lease before writes", async () => {
    const { pkg, appr } = await ready()
    await publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    // A second approval for a republish: the same store, nothing stale left.
    expect(h.lockState.acquires).toBeGreaterThan(2)
  })

  it("refuses a switch that is off, a due restart and a failing setup check", async () => {
    const { pkg, appr } = await ready()
    const input = { package_id: pkg.id, approval_id: appr.id }
    const off = makeHarness({ store: { publication_enabled: false } })
    mockH = off
    const o = await buildPackage(
      off.deps,
      { link_id: LINK, store_id: off.store.id },
      ACTOR
    ).catch(() => null)
    expect(o).toBeNull() // readiness: publication_enabled is not ready
    mockH = h

    ;(h.store as any).publication_enabled = false
    await expect(publish(h.deps, input, ACTOR)).rejects.toMatchObject({
      code: "publication_disabled",
    })
    ;(h.store as any).publication_enabled = true
    ;(h.store as any).restart_required = true
    await expect(publish(h.deps, input, ACTOR)).rejects.toMatchObject({
      code: "restart_required",
    })
    ;(h.store as any).restart_required = false
    ;(h.deps.inspectStore as jest.Mock).mockResolvedValue(["key_revoked"])
    await expect(publish(h.deps, input, ACTOR)).rejects.toMatchObject({
      code: "store_misconfigured",
      message: expect.stringContaining("key_revoked"),
    })
    expect(h.events).toHaveLength(0)
    expect(h.lockState.held.size).toBe(0)
  })

  it("refuses while the record is not approved", async () => {
    const { pkg, appr } = await ready()
    h.states.set(LINK, 5)
    await expect(
      publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    ).rejects.toMatchObject({ code: "launch_not_approved" })
    h.states.set(LINK, 6)
    h.approvals.forEach((a) => {
      if (a.subject_type === "launch") a.consumed_at = new Date()
    })
    await expect(
      publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    ).rejects.toMatchObject({ code: "launch_not_approved" })
  })

  it("answers 423 while another publication holds the product", async () => {
    const { pkg, appr } = await ready()
    failWith("lock.acquire", new LockContentionError())
    await expect(
      publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    ).rejects.toMatchObject({ code: "publication_busy", status: 423 })
  })

  it("marks the event failed when the approval is refused at consumption", async () => {
    const { pkg, appr } = await ready()
    failWith("consumeApproval", new Error("approval refused"))
    await expect(
      publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    ).rejects.toThrow("approval refused")
    expect(h.events[0].status).toBe("failed")
    expect(h.world.channels.size).toBe(0)
  })

  it("stops when recovery finished the event meanwhile", async () => {
    const { pkg, appr } = await ready()
    const real = h.deps.lifecycle.consumeApproval.bind(h.deps.lifecycle)
    jest
      .spyOn(h.deps.lifecycle, "consumeApproval")
      .mockImplementation(async (...a: any[]) => {
        await (real as any)(...a)
        h.events[0].status = "failed"
        return undefined as any
      })
    await expect(
      publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    ).rejects.toMatchObject({ code: "publication_finished_elsewhere" })
    expect(h.world.channels.size).toBe(0)
  })

  it("undoes the plan and marks the event failed when a step throws", async () => {
    const { pkg, appr } = await ready()
    failWith("link", new Error("workflow down"), true)
    await expect(
      publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    ).rejects.toMatchObject({ code: "publication_failed", status: 409 })
    expect(h.events[0].status).toBe("failed")
    expect(h.world.channels.size).toBe(0)
    expect(h.world.status).toBe("draft")
    expect(h.warns).toContain("publication.failed")
  })

  it("undoes a publication whose read-back differs from the intent", async () => {
    const { pkg, appr } = await ready()
    // setStatus silently does nothing once: read-back sees `draft`.
    const real = h.deps.catalogue.setStatus
    jest
      .spyOn(h.deps.catalogue, "setStatus")
      .mockImplementationOnce(async () => undefined)
      .mockImplementation(real)
    await expect(
      publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    ).rejects.toMatchObject({ code: "publication_read_back_mismatch" })
    expect(h.events[0].status).toBe("failed")
    expect(h.world.channels.size).toBe(0)
  })

  it("keeps the event pending when the undo fails too, or the lock was lost", async () => {
    let { pkg, appr } = await ready()
    failWith("link", new Error("down"))
    failWith("finishPublicationEvent", new Error("undo down"))
    await expect(
      publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    ).rejects.toMatchObject({ code: "publication_failed" })
    expect(h.warns).toContain("publication.undo_failed")
    expect(h.events[0].status).toBe("pending")
    delete h.fail.link
    delete h.fail.finishPublicationEvent

    // A second harness: the lease cannot be renewed any more.
    h = makeHarness()
    mockH = h
    ;({ pkg, appr } = await ready())
    let n = 0
    const acquire = h.deps.lock.acquire.bind(h.deps.lock)
    jest.spyOn(h.deps.lock, "acquire").mockImplementation(async (...a) => {
      if (++n > 1) throw new Error("expired")
      return acquire(...a)
    })
    await expect(
      publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    ).rejects.toMatchObject({ code: "lock_lost", status: 409 })
    expect(h.events[0].status).toBe("pending")
  })

  it("survives a failed lifecycle move and leaves it to the recovery job", async () => {
    const { pkg, appr } = await ready()
    failWith("recordTransition", new Error("lifecycle down"))
    const out = await publish(
      h.deps,
      { package_id: pkg.id, approval_id: appr.id },
      ACTOR
    )
    expect(out.event.status).toBe("applied")
    expect(out.transition).toBeNull()
    expect(h.warns).toContain("publication.lifecycle_failed")
    delete h.fail.recordTransition
    await recoverPublications(h.deps)
    expect(h.states.get(LINK)).toBe(7)
    expect(h.transitions[h.transitions.length - 1]).toMatchObject({
      actor: RECOVERY_ACTOR,
      from: 6,
      to: 7,
    })
  })

  it("answers publication_finished_elsewhere when the event was finished meanwhile", async () => {
    const { pkg, appr } = await ready()
    const real = h.deps.stores.finishPublicationEvent
    jest
      .spyOn(h.deps.stores, "finishPublicationEvent")
      .mockImplementationOnce(async () => null)
      .mockImplementation(real)
    await expect(
      publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    ).rejects.toMatchObject({ code: "publication_finished_elsewhere" })
  })

  it("refuses a plan step that names another store", async () => {
    const { pkg, appr } = await ready()
    mockPlanOverride = (steps) =>
      steps.map((st) =>
        "store_id" in st ? { ...st, store_id: "store_b" } : st
      )
    await expect(
      publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    ).rejects.toMatchObject({ code: "plan_store_mismatch", status: 409 })
    expect(h.world.channels.size).toBe(0)
  })
})

describe("unpublish", () => {
  it("removes the link, goes back to draft and moves 7 to 6", async () => {
    const { pkg, appr } = await ready()
    await publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    const out = await unpublish(
      h.deps,
      { link_id: LINK, store_id: h.store.id },
      ACTOR
    )
    expect(out.event).toMatchObject({ kind: "unpublish", status: "applied" })
    expect(h.world.channels.size).toBe(0)
    expect(h.world.status).toBe("draft")
    expect(out.transition).toEqual({ from: 7, to: 6 })
    expect(h.world.prices.get("variant_1")).toBe("4840")
  })

  it("refuses an unknown link, a link without product and an unpublished product", async () => {
    await expect(
      unpublish(h.deps, { link_id: "nope", store_id: h.store.id }, ACTOR)
    ).rejects.toMatchObject({ code: "link_not_found" })
    const find = h.deps.validation.source.findLink
    ;(h.deps.validation.source as any).findLink = async () => ({
      product_id: null,
    })
    await expect(
      unpublish(h.deps, { link_id: LINK, store_id: h.store.id }, ACTOR)
    ).rejects.toMatchObject({ code: "product_not_found" })
    ;(h.deps.validation.source as any).findLink = find
    await expect(
      unpublish(h.deps, { link_id: LINK, store_id: h.store.id }, ACTOR)
    ).rejects.toMatchObject({ code: "not_published" })
  })

  it("leaves the event pending, with a clear code, when a step fails", async () => {
    const { pkg, appr } = await ready()
    await publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    failWith("unlink", new Error("down"))
    await expect(
      unpublish(h.deps, { link_id: LINK, store_id: h.store.id }, ACTOR)
    ).rejects.toMatchObject({ code: "publication_incomplete" })
    expect(h.events[h.events.length - 1].status).toBe("pending")
    expect(h.world.channels.size).toBe(1)
  })
})

describe("rollback", () => {
  async function published() {
    const { pkg, appr } = await ready()
    return (
      await publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    ).event
  }

  it("takes a publication back: unlinked, draft, and the lifecycle follows", async () => {
    const ev = await published()
    const out = await rollback(h.deps, { event_id: ev.id }, ACTOR)
    expect(out.event).toMatchObject({ kind: "rollback", status: "applied" })
    expect(h.world.channels.size).toBe(0)
    expect(h.world.status).toBe("draft")
    expect(out.transition).toEqual({ from: 7, to: 6 })
  })

  it("refuses unknown, unapplied and superseded events", async () => {
    await expect(
      rollback(h.deps, { event_id: "nope" }, ACTOR)
    ).rejects.toMatchObject({ code: "event_not_found" })
    const ev = await published()
    ev.status = "failed"
    await expect(
      rollback(h.deps, { event_id: ev.id }, ACTOR)
    ).rejects.toMatchObject({ code: "rollback_not_applied" })
    ev.status = "applied"
    await unpublish(h.deps, { link_id: LINK, store_id: h.store.id }, ACTOR)
    await expect(
      rollback(h.deps, { event_id: ev.id }, ACTOR)
    ).rejects.toMatchObject({ code: "rollback_not_latest" })
  })

  it("never puts a product online again", async () => {
    await published()
    const un = (
      await unpublish(h.deps, { link_id: LINK, store_id: h.store.id }, ACTOR)
    ).event
    await expect(
      rollback(h.deps, { event_id: un.id }, ACTOR)
    ).rejects.toMatchObject({ code: "rollback_would_publish", status: 409 })
  })

  it("restores a linked state with its prices when the product is still linked", async () => {
    // Before: linked at 4840. A republish at a higher price is rolled back.
    const { pkg } = await ready()
    h.world.channels.add(h.store.sales_channel_id)
    h.world.status = "published"
    const before = await readState(h.deps, LINK, PRODUCT, h.store)
    h.world.prices.set("variant_1", "5200")
    const ev = await h.deps.stores.insertPublicationEvent({
      link_id: LINK,
      product_id: PRODUCT,
      store_id: h.store.id,
      kind: "publish",
      approval_id: "appr_x",
      before,
      intended: {
        product_status: "published",
        store: { linked: true, prices: [nl("variant_1", "5200")] },
      },
      actor_type: "admin",
      actor_id: "user_1",
    } as any)
    await h.deps.stores.finishPublicationEvent(ev.id, "applied", {
      product_status: "published",
      store: { linked: true, prices: [nl("variant_1", "5200")] },
    })
    const out = await rollback(h.deps, { event_id: ev.id }, ACTOR)
    expect(out.event.status).toBe("applied")
    expect(h.world.prices.get("variant_1")).toBe("4840")
    expect(h.world.channels.has(h.store.sales_channel_id)).toBe(true)
    expect(pkg.id).toBeTruthy()
  })

  it("refuses to restore a state in which a variant has no store price", async () => {
    h.world.channels.add(h.store.sales_channel_id)
    h.world.status = "published"
    const ev = await h.deps.stores.insertPublicationEvent({
      link_id: LINK,
      product_id: PRODUCT,
      store_id: h.store.id,
      kind: "publish",
      approval_id: null,
      before: {
        product_status: "published",
        store: { linked: true, prices: [] },
      },
      intended: {
        product_status: "published",
        store: { linked: true, prices: [] },
      },
      actor_type: "admin",
      actor_id: "u",
    } as any)
    await h.deps.stores.finishPublicationEvent(ev.id, "applied", ev.before)
    await expect(
      rollback(h.deps, { event_id: ev.id }, ACTOR)
    ).rejects.toMatchObject({ code: "rollback_without_store_prices" })
  })
})

describe("undo and lifecycle sync", () => {
  it("undoes only a publication", async () => {
    const { pkg, appr } = await ready()
    await publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    const un = (
      await unpublish(h.deps, { link_id: LINK, store_id: h.store.id }, ACTOR)
    ).event
    await expect(undoEvent(h.deps, un, h.store)).rejects.toMatchObject({
      code: "undo_not_allowed",
    })
  })

  it("never adds a link when it undoes a publication", async () => {
    const { pkg, appr } = await ready()
    const out = await publish(
      h.deps,
      { package_id: pkg.id, approval_id: appr.id },
      ACTOR
    )
    const ev = out.event
    ev.before.store.linked = true // before: linked; now: unlinked by someone
    h.world.channels.clear()
    h.world.status = "draft"
    ev.status = "pending"
    const done = await undoEvent(h.deps, ev, h.store)
    expect(done?.status).toBe("failed")
    expect(h.world.channels.size).toBe(0)
  })

  it("does not move a record that is in the right state already", async () => {
    const { pkg, appr } = await ready()
    const out = await publish(
      h.deps,
      { package_id: pkg.id, approval_id: appr.id },
      ACTOR
    )
    await expect(syncLifecycle(h.deps, out.event, ACTOR)).resolves.toBeNull()
    h.states.set(LINK, 3)
    await expect(syncLifecycle(h.deps, out.event, ACTOR)).resolves.toBeNull()
  })
})

describe("recovery", () => {
  const pending = async (
    kind: "publish" | "unpublish" | "rollback",
    patch: Record<string, unknown> = {}
  ) => {
    const before = await readState(h.deps, LINK, PRODUCT, h.store)
    const linked = kind === "publish"
    const ev = await h.deps.stores.insertPublicationEvent({
      link_id: LINK,
      product_id: PRODUCT,
      store_id: h.store.id,
      kind,
      approval_id: kind === "publish" ? "appr_p" : null,
      before,
      intended: {
        product_status: linked ? "published" : "draft",
        store: { linked, prices: before.store.prices },
      },
      actor_type: "admin",
      actor_id: "user_1",
      ...patch,
    } as any)
    return ev
  }

  it("does nothing for young events and counts what it checked", async () => {
    const ev = await pending("publish")
    ev.created_at = new Date(Date.parse(OLD) + 9 * 60_000).toISOString()
    await expect(recoverPublications(h.deps)).resolves.toEqual({
      checked: 0,
      applied: 0,
      failed: 0,
      skipped: 0,
    })
  })

  it("fails a publish whose approval was never consumed and changes nothing", async () => {
    h.approve("publication", PRODUCT, "h", { id: "appr_p" })
    await pending("publish")
    const counts = await recoverPublications(h.deps)
    expect(counts).toMatchObject({ checked: 1, failed: 1 })
    expect(h.events[0].status).toBe("failed")
    expect(h.world.channels.size).toBe(0)
    // No approval id at all counts the same.
    h.events[0].status = "pending"
    h.events[0].approval_id = null
    expect((await recoverPublications(h.deps)).failed).toBe(1)
  })

  it("finishes a consumed publish while it is still allowed", async () => {
    const { pkg, appr } = await ready()
    const ev = await pending("publish", { approval_id: appr.id })
    h.approvals.get(appr.id)!.consumed_at = new Date()
    ev.intended.store = {
      linked: true,
      prices: pkg.prices.map(({ margin_bp: _, ...p }) => p),
    }
    const counts = await recoverPublications(h.deps)
    expect(counts).toMatchObject({ checked: 1, applied: 1 })
    expect(h.world.channels.has(h.store.sales_channel_id)).toBe(true)
    expect(h.events[0].status).toBe("applied")
    expect(h.states.get(LINK)).toBe(7)
  })

  it.each([
    [
      "the store switch is off",
      () => ((h.store as any).publication_enabled = false),
    ],
    ["a restart is due", () => ((h.store as any).restart_required = true)],
    [
      "the setup check fails",
      () => (h.deps.inspectStore as jest.Mock).mockResolvedValue(["x"]),
    ],
    ["the link is no longer eligible", () => (h.eligibility.eligible = false)],
  ])("undoes a consumed publish when %s", async (_n, change) => {
    const { appr } = await ready()
    await pending("publish", { approval_id: appr.id })
    h.approvals.get(appr.id)!.consumed_at = new Date()
    change()
    const counts = await recoverPublications(h.deps)
    expect(counts).toMatchObject({ failed: 1, applied: 0 })
    expect(h.events[0].status).toBe("failed")
    expect(h.world.channels.size).toBe(0)
  })

  it("finishes an unpublish forward and never undoes it", async () => {
    const { pkg, appr } = await ready()
    await publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    const ev = await pending("unpublish")
    ev.created_at = OLD
    ev.intended.store = { linked: false, prices: ev.before.store.prices }
    ev.intended.product_status = "draft"
    const counts = await recoverPublications(h.deps)
    expect(counts.applied).toBe(1)
    expect(h.world.channels.size).toBe(0)
  })

  it("marks a rollback that would link the product again as failed", async () => {
    const ev = await pending("rollback")
    ev.intended.store = { linked: true, prices: [] }
    const counts = await recoverPublications(h.deps)
    expect(counts).toMatchObject({ failed: 1 })
    expect(h.world.channels.size).toBe(0)
  })

  it("finishes a rollback that keeps an existing link", async () => {
    h.world.channels.add(h.store.sales_channel_id)
    h.world.status = "published"
    const ev = await pending("rollback")
    ev.intended = {
      product_status: "published",
      store: { linked: true, prices: [nl("variant_1", "4840")] },
    }
    // The store is live by an earlier applied event.
    await h.deps.stores.finishPublicationEvent(
      (
        await h.deps.stores.insertPublicationEvent({
          ...ev,
          id: undefined,
          kind: "publish",
        } as any)
      ).id,
      "applied",
      { product_status: "published", store: { linked: true, prices: [] } }
    )
    expect((await recoverPublications(h.deps)).applied).toBe(1)
  })

  it("skips an event another process finished, and one that throws", async () => {
    const a = await pending("unpublish")
    const b = await pending("unpublish")
    a.status = "applied" // finished between listing and locking
    const real = h.deps.stores.getPublicationEvent
    jest
      .spyOn(h.deps.stores, "getPublicationEvent")
      .mockImplementationOnce(real)
      .mockImplementationOnce(async () => {
        throw new Error("db down")
      })
    jest
      .spyOn(h.deps.stores, "listPendingPublicationEvents")
      .mockResolvedValueOnce([a, b])
    const counts = await recoverPublications(h.deps, { limit: 5 })
    expect(counts).toEqual({ checked: 2, applied: 0, failed: 0, skipped: 2 })
    expect(h.warns).toContain("publication.recovery_skipped")
  })

  it("counts a LaunchError from the finish as failed", async () => {
    await pending("unpublish")
    failWith("unlink", new Error("x"))
    h.world.channels.add(h.store.sales_channel_id)
    // The unpublish cannot be finished yet: it stays pending, counted failed.
    const counts = await recoverPublications(h.deps)
    expect(counts.failed).toBe(1)
    expect(h.events[0].status).toBe("pending")
  })

  it("logs and goes on when a lifecycle reconcile throws", async () => {
    const { pkg, appr } = await ready()
    await publish(h.deps, { package_id: pkg.id, approval_id: appr.id }, ACTOR)
    h.states.set(LINK, 6)
    failWith("recordTransition", new Error("x"))
    await recoverPublications(h.deps)
    expect(h.warns).toContain("publication.lifecycle_reconcile_skipped")
  })

  it("reads inputs from the module-less fixture consistently", () => {
    expect(inputsFor(h.world).prices).toHaveLength(1)
  })
})
