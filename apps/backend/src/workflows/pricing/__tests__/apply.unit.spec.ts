import { applyProposal } from "../apply"
import { container } from "./fakes"

const actor = { type: "admin" as const, id: "user_1" }
const other = { type: "admin" as const, id: "user_2" }
const S = "acstore_a"
const KEY = `${S}|variant_1|`
const NOW = () => new Date("2026-12-11T12:00:00Z")

async function failure(p: Promise<unknown>) {
  try {
    await p
  } catch (e) {
    return e as {
      code: string
      status: number
      details: Record<string, unknown>
    }
  }
  throw new Error("did not throw")
}

function setup() {
  const t = container()
  t.costs.observed_at = new Date("2026-12-11T11:00:00Z")
  t.prices.prices.set(KEY, 2500)
  const p = t.pricing.open(S)
  const run = (over: Record<string, unknown> = {}, env = {}) =>
    applyProposal(
      t.c,
      { store_id: S, proposal_id: p.id, actor, ...over },
      NOW,
      env
    )
  const state = () => t.pricing.proposals.get(p.id)!
  return { ...t, p, run, state }
}

describe("applyProposal", () => {
  it("authorizes price.apply per attempt with the bound params, writes, verifies, records history and confirms", async () => {
    const t = setup()
    const r = await t.run({ approval_id: "apr_9" })
    expect(t.governance.calls[0]).toMatchObject({
      actor,
      action: "price.apply",
      store_id: S,
      market: "nl",
      resource: { type: "price_proposal", id: t.p.id },
      effect_mode: "live",
      params: {
        store_id: S,
        variant_id: "variant_1",
        region_id: null,
        currency: "eur",
        expected_current_minor: 2500,
        new_minor: 2700,
      },
      risk: "medium",
      approval_id: "apr_9",
      data_observed_at: "2026-12-11T11:00:00.000Z",
      idempotency_key: `price.apply:${t.p.id}:1`,
    })
    expect(t.prices.prices.get(KEY)).toBe(2700)
    expect(r.proposal.status).toBe("applied")
    expect(r.history).toMatchObject({
      old_minor: 2500,
      new_minor: 2700,
      verification: "verified",
      verified_minor: 2700,
      applied_by: "user_1",
    })
    expect(t.governance.confirms).toEqual([
      { key: `price.apply:${t.p.id}:1`, status: "succeeded" },
    ])
    expect(t.exceptions.opened).toEqual([])
  })

  it("cost changed since the proposal: 409 cost_changed_since_proposal, nothing written (IR-W2-16 F5)", async () => {
    const t = setup()
    t.costs.inputs = {
      ...t.costs.inputs,
      rule_set: { ...t.costs.inputs.rule_set, max_change_bp: 1234 },
    }
    expect(await failure(t.run())).toMatchObject({
      code: "cost_changed_since_proposal",
      status: 409,
    })
    expect(t.prices.writes).toEqual([])
    expect(t.governance.calls).toEqual([])
  })

  it("a rollback is exempt from the cost re-derive", async () => {
    const t = setup()
    t.pricing.history.push({
      id: "phist_0",
      store_id: S,
      variant_id: "variant_1",
      region_id: null,
    })
    t.state().source = "rollback"
    t.state().rollback_of_history_id = "phist_0"
    t.costs.fail = new Error("must not be called")
    const r = await t.run()
    expect(r.proposal.status).toBe("applied")
  })

  it("a rollback whose history entry is no longer the newest change: 409 rollback_not_head, stale, nothing written (IR-W2-34 F3)", async () => {
    const t = setup()
    const h = (id: string) => ({
      id,
      store_id: S,
      variant_id: "variant_1",
      region_id: null,
    })
    t.pricing.history.push(h("phist_0"), h("phist_1"))
    t.state().source = "rollback"
    t.state().rollback_of_history_id = "phist_0"
    expect(await failure(t.run())).toMatchObject({
      code: "rollback_not_head",
      status: 409,
      details: { head_history_id: "phist_1" },
    })
    expect(t.prices.writes).toEqual([])
    expect(t.state().status).toBe("stale")
    expect(t.governance.confirms[0].status).toBe("failed")
  })

  it("deny: 403 governance_denied, nothing written, proposal stays open", async () => {
    const t = setup()
    t.governance.decision = "deny"
    expect(await failure(t.run())).toMatchObject({
      code: "governance_denied",
      status: 403,
      details: { reasons: ["level_0"] },
    })
    expect(t.prices.writes).toEqual([])
    expect(t.state().status).toBe("proposed")
  })

  it("require_approval: 403 with the approval request", async () => {
    const t = setup()
    t.governance.decision = "require_approval"
    expect(await failure(t.run())).toMatchObject({
      code: "approval_required",
      details: { approval_request_id: "apr_1" },
    })
    expect(t.prices.writes).toEqual([])
  })

  it("compare-and-set: a moved store price gives 409 price_changed_since_proposal; stale; governance failed", async () => {
    const t = setup()
    t.prices.prices.set(KEY, 2600)
    expect(await failure(t.run())).toMatchObject({
      code: "price_changed_since_proposal",
      status: 409,
      details: { expected_minor: 2500, current_minor: 2600 },
    })
    expect(t.state()).toMatchObject({ status: "stale", conflict_minor: 2600 })
    expect(t.governance.confirms[0].status).toBe("failed")
    expect(t.prices.writes).toEqual([])
  })

  it("a writer between the re-read and the write (AG-012-02d): the write is a compare-and-set, 409, the other price stays", async () => {
    const t = setup()
    t.prices.beforeWrite = (k) => t.prices.prices.set(k, 2650)
    expect(await failure(t.run())).toMatchObject({
      code: "price_changed_since_proposal",
      status: 409,
      details: { expected_minor: 2500, current_minor: 2650 },
    })
    expect(t.prices.prices.get(KEY)).toBe(2650)
    expect(t.prices.writes).toEqual([])
    expect(t.state()).toMatchObject({ status: "stale", conflict_minor: 2650 })
    expect(t.governance.confirms[0].status).toBe("failed")
    expect(t.pricing.history).toHaveLength(0)
  })

  it("two applies on one price: one wins, the other gets 409 price_changed_since_proposal", async () => {
    const t = setup()
    const q = t.pricing.open(S, { proposed_minor: 2800 })
    const results = await Promise.allSettled([
      t.run(),
      applyProposal(t.c, { store_id: S, proposal_id: q.id, actor }, NOW, {}),
    ])
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    const bad = results.filter(
      (r) => r.status === "rejected"
    ) as PromiseRejectedResult[]
    expect(bad).toHaveLength(1)
    expect(bad[0].reason.code).toBe("price_changed_since_proposal")
    expect(t.pricing.history).toHaveLength(1)
    expect(t.prices.writes).toHaveLength(1)
  })

  it("the same proposal applied twice at once: one history entry, the other 409 proposal_not_open", async () => {
    const t = setup()
    const results = await Promise.allSettled([t.run(), t.run()])
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    const bad = results.find(
      (r) => r.status === "rejected"
    ) as PromiseRejectedResult
    expect(bad.reason.code).toBe("proposal_not_open")
    expect(t.pricing.history).toHaveLength(1)
  })

  it("refuses a proposal that is not open", async () => {
    const t = setup()
    t.state().status = "rejected"
    expect(await failure(t.run())).toMatchObject({
      code: "proposal_not_open",
      details: { status: "rejected" },
    })
    expect(t.governance.calls).toEqual([])
  })

  describe("attempts (IR-W2-03 HIGH-1)", () => {
    it("allow, certain write failure, pause, retry: the retry is a new attempt and is denied", async () => {
      const t = setup()
      t.prices.failWrite = () => {
        throw new Error("boom")
      }
      await expect(t.run()).rejects.toThrow("boom")
      expect(t.state()).toMatchObject({ status: "proposed", apply_attempt: 2 })
      expect(t.governance.confirms).toEqual([
        { key: `price.apply:${t.p.id}:1`, status: "failed" },
      ])
      t.prices.failWrite = null
      t.governance.decision = "deny" // e.g. a price_changes pause
      expect(await failure(t.run())).toMatchObject({
        code: "governance_denied",
      })
      expect(t.governance.calls.map((c) => c.idempotency_key)).toEqual([
        `price.apply:${t.p.id}:1`,
        `price.apply:${t.p.id}:3`,
      ])
      expect(t.prices.writes).toEqual([])
      t.governance.decision = "allow"
      await t.run()
      expect(t.prices.prices.get(KEY)).toBe(2700)
      expect(
        t.governance.calls[t.governance.calls.length - 1].idempotency_key
      ).toBe(`price.apply:${t.p.id}:4`) // every apply takes a new number
    })

    it("crash between allow and claim: the stored allow is never replayed (IR-W2-16 F1)", async () => {
      const t = setup()
      const claim = t.pricing.claimApply.bind(t.pricing)
      t.pricing.claimApply = async () => {
        throw new Error("crash before claim")
      }
      await expect(t.run()).rejects.toThrow("crash before claim")
      // The allow for attempt 1 is stored in governance (replayed on a repeat).
      expect(t.governance.allows.has(`price.apply:${t.p.id}:1`)).toBe(true)
      expect(t.state()).toMatchObject({ status: "proposed", apply_attempt: 1 })
      t.pricing.claimApply = claim
      t.governance.decision = "deny" // a pause meanwhile
      expect(await failure(t.run())).toMatchObject({
        code: "governance_denied",
      })
      expect(t.governance.calls.map((c) => c.idempotency_key)).toEqual([
        `price.apply:${t.p.id}:1`,
        `price.apply:${t.p.id}:2`,
      ])
      expect(t.prices.writes).toEqual([])
    })

    it("stores only the approval governance returned, never the caller's (SEC-0915-29)", async () => {
      const t = setup()
      const orig = t.governance.authorize.bind(t.governance)
      t.governance.authorize = async (req) => ({
        ...(await orig(req)),
        approval_id: undefined,
      })
      await applyProposal(
        t.c,
        {
          store_id: S,
          proposal_id: t.p.id,
          actor,
          approval_id: "apr_forged",
        },
        NOW,
        {}
      )
      expect(t.state().approval_id).toBeNull()
    })

    it("409 currency_changed when the store's currency differs from the proposal's (IR-W2-16 F6)", async () => {
      const t = setup()
      t.state().currency = "gbp"
      expect(await failure(t.run())).toMatchObject({
        code: "currency_changed",
        status: 409,
      })
      expect(t.governance.calls).toEqual([])
      expect(t.prices.writes).toEqual([])
    })

    it("another admin finishes an `applying` proposal whose write happened, without a new authorization", async () => {
      const t = setup()
      Object.assign(t.state(), {
        status: "applying",
        apply_attempt: 1,
        claimed_by: "user_1",
      })
      t.prices.prices.set(KEY, 2700)
      const r = await applyProposal(
        t.c,
        { store_id: S, proposal_id: t.p.id, actor: other },
        NOW,
        {}
      )
      expect(t.governance.calls).toEqual([])
      expect(t.prices.writes).toEqual([])
      expect(r.history).toMatchObject({
        verification: "verified",
        applied_by: "user_2",
      })
      expect(t.governance.confirms).toEqual([
        { key: `price.apply:${t.p.id}:1`, status: "succeeded" },
      ])
    })

    it("an `applying` proposal whose write did not happen: the attempt is released and a new one is authorized for this admin", async () => {
      const t = setup()
      Object.assign(t.state(), {
        status: "applying",
        apply_attempt: 1,
        claimed_by: "user_1",
      })
      await applyProposal(
        t.c,
        { store_id: S, proposal_id: t.p.id, actor: other },
        NOW,
        {}
      )
      expect(t.governance.confirms[0]).toEqual({
        key: `price.apply:${t.p.id}:1`,
        status: "failed",
      })
      expect(t.governance.calls).toHaveLength(1)
      expect(t.governance.calls[0]).toMatchObject({
        actor: other,
        idempotency_key: `price.apply:${t.p.id}:3`,
      })
      expect(t.prices.writes).toEqual([2700])
    })

    it("an `applying` proposal with an unexpected price goes stale with an exception", async () => {
      const t = setup()
      Object.assign(t.state(), { status: "applying", apply_attempt: 1 })
      t.prices.prices.set(KEY, 9999)
      expect(await failure(t.run())).toMatchObject({
        code: "price_write_uncertain",
      })
      expect(t.state().status).toBe("stale")
      expect(t.governance.confirms[0].status).toBe("uncertain")
      expect(t.governance.calls).toEqual([])
    })

    it("an `applying` proposal finished meanwhile is not open", async () => {
      const t = setup()
      t.state().status = "applying"
      const get = t.pricing.getProposal.bind(t.pricing)
      let n = 0
      t.pricing.getProposal = async (s: string, id: string) => {
        const r = await get(s, id)
        return ++n === 2 ? { ...r, status: "applied" } : r
      }
      expect(await failure(t.run())).toMatchObject({
        code: "proposal_not_open",
      })
    })
  })

  describe("cost freshness (MEDIUM-1)", () => {
    it("409 cost_stale when the cost data is older than PRICING_COST_MAX_AGE_S; nothing authorized", async () => {
      const t = setup()
      expect(
        await failure(t.run({}, { PRICING_COST_MAX_AGE_S: "60" }))
      ).toMatchObject({ code: "cost_stale", details: { max_age_s: 60 } })
      expect(t.governance.calls).toEqual([])
    })

    it("rollbacks are exempt", async () => {
      const t = setup()
      t.pricing.history.push({
        id: "phist_0",
        store_id: S,
        variant_id: "variant_1",
        region_id: null,
      })
      t.state().source = "rollback"
      t.state().rollback_of_history_id = "phist_0"
      await t.run({}, { PRICING_COST_MAX_AGE_S: "60" })
      expect(t.state().status).toBe("applied")
    })
  })

  describe("write outcomes", () => {
    it("a failed call whose write went through is recorded", async () => {
      const t = setup()
      t.prices.failWrite = (k, a) => {
        t.prices.prices.set(k, a)
        throw new Error("lost response")
      }
      const r = await t.run()
      expect(r.history.verification).toBe("verified")
    })

    it("an unknown outcome goes stale, confirms uncertain and opens an exception", async () => {
      const t = setup()
      t.prices.failWrite = (k) => {
        t.prices.prices.set(k, 9999)
        throw new Error("partial")
      }
      expect(await failure(t.run())).toMatchObject({
        code: "price_write_uncertain",
        details: { observed_minor: 9999 },
      })
      expect(t.governance.confirms[0].status).toBe("uncertain")
      expect(t.exceptions.opened[0]).toMatchObject({
        kind: "price_changed",
        reason_code: "price_write_uncertain",
        severity: "high",
      })
    })

    it("an unreadable price after a failed write counts as unknown", async () => {
      const t = setup()
      t.prices.failWrite = () => {
        t.prices.readFail = true
        throw new Error("down")
      }
      expect(await failure(t.run())).toMatchObject({
        code: "price_write_uncertain",
        details: { observed_minor: null },
      })
    })

    it("a read-back mismatch is recorded as `mismatch`, confirmed uncertain, with an exception", async () => {
      const t = setup()
      t.prices.afterWrite = (k) => t.prices.prices.set(k, 2650)
      const r = await t.run()
      expect(r.history).toMatchObject({
        verification: "mismatch",
        verified_minor: 2650,
      })
      expect(t.governance.confirms[0].status).toBe("uncertain")
      expect(t.exceptions.opened[0]).toMatchObject({
        reason_code: "price_verification_mismatch",
      })
    })

    it("recording fails after the write: exception price_apply_inconsistent, uncertain; the next apply records it", async () => {
      const t = setup()
      t.pricing.recordFail = Object.assign(new Error("db"), {
        code: "db_down",
      })
      await expect(t.run()).rejects.toThrow("db")
      expect(t.state().status).toBe("applying")
      expect(t.prices.prices.get(KEY)).toBe(2700)
      expect(t.governance.confirms).toEqual([
        { key: `price.apply:${t.p.id}:1`, status: "uncertain" },
      ])
      expect(t.exceptions.opened[0]).toMatchObject({
        reason_code: "price_apply_inconsistent",
        evidence: expect.objectContaining({ error_code: "db_down" }),
      })
      const r = await t.run()
      expect(r.history.verification).toBe("verified")
      expect(t.prices.writes).toEqual([2700])
    })
  })

  it("423 price_busy when the price lock cannot be taken", async () => {
    const t = setup()
    t.locking.lockBusy = true
    expect(await failure(t.run())).toMatchObject({
      code: "price_busy",
      status: 423,
    })
  })

  it("without a bound governance module it denies (DenyAllGovernance)", async () => {
    const t = setup()
    delete t.registry.governance
    expect(await failure(t.run())).toMatchObject({
      code: "governance_denied",
      details: { reasons: ["governance_not_configured"] },
    })
  })

  it("other store: 404", async () => {
    const t = setup()
    expect(
      await failure(
        applyProposal(t.c, {
          store_id: "acstore_b",
          proposal_id: t.p.id,
          actor,
        })
      )
    ).toMatchObject({ status: 404 })
  })
})
