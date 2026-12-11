import { applyProposal } from "../apply"
import { container } from "./fakes"

const actor = { type: "admin" as const, id: "user_1" }
const S = "acstore_a"
const KEY = `${S}|variant_1|`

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
  t.prices.prices.set(KEY, 2500)
  const p = t.pricing.open(S)
  const run = (over: Record<string, unknown> = {}) =>
    applyProposal(
      t.c,
      { store_id: S, proposal_id: p.id, actor, ...over },
      () => new Date("2026-12-11T12:00:00Z")
    )
  return { ...t, p, run }
}

describe("applyProposal", () => {
  it("authorizes price.apply with the bound params, writes, verifies, records history and confirms", async () => {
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
      idempotency_key: `price.apply:${t.p.id}`,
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
      { key: `price.apply:${t.p.id}`, status: "succeeded" },
    ])
    expect(t.exceptions.opened).toEqual([])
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
    expect(t.pricing.proposals.get(t.p.id)!.status).toBe("proposed")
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

  it("409 price_changed when the store price moved; the proposal goes stale and governance gets failed", async () => {
    const t = setup()
    t.prices.prices.set(KEY, 2600)
    expect(await failure(t.run())).toMatchObject({
      code: "price_changed",
      status: 409,
      details: { expected_minor: 2500, current_minor: 2600 },
    })
    expect(t.pricing.proposals.get(t.p.id)).toMatchObject({
      status: "stale",
      conflict_minor: 2600,
    })
    expect(t.governance.confirms[0].status).toBe("failed")
    expect(t.prices.writes).toEqual([])
  })

  it("two applies on one price: one wins, the other gets 409 price_changed", async () => {
    const t = setup()
    const q = t.pricing.open(S, { proposed_minor: 2800 })
    const results = await Promise.allSettled([
      t.run(),
      applyProposal(t.c, { store_id: S, proposal_id: q.id, actor }),
    ])
    const ok = results.filter((r) => r.status === "fulfilled")
    const bad = results.filter(
      (r) => r.status === "rejected"
    ) as PromiseRejectedResult[]
    expect(ok).toHaveLength(1)
    expect(bad).toHaveLength(1)
    expect(bad[0].reason.code).toBe("price_changed")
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
    t.pricing.proposals.get(t.p.id)!.status = "rejected"
    expect(await failure(t.run())).toMatchObject({
      code: "proposal_not_open",
      details: { status: "rejected" },
    })
    expect(t.governance.calls).toEqual([])
  })

  it("finishes an `applying` proposal whose write already happened (crash recovery)", async () => {
    const t = setup()
    t.pricing.proposals.get(t.p.id)!.status = "applying"
    t.prices.prices.set(KEY, 2700)
    const r = await t.run()
    expect(t.prices.writes).toEqual([])
    expect(r.history.verification).toBe("verified")
  })

  it("writes an `applying` proposal whose write did not happen yet", async () => {
    const t = setup()
    t.pricing.proposals.get(t.p.id)!.status = "applying"
    await t.run()
    expect(t.prices.writes).toEqual([2700])
  })

  it("a write that certainly failed reopens the proposal and confirms failed", async () => {
    const t = setup()
    t.prices.failWrite = () => {
      throw new Error("boom")
    }
    await expect(t.run()).rejects.toThrow("boom")
    expect(t.pricing.proposals.get(t.p.id)!.status).toBe("proposed")
    expect(t.governance.confirms[0].status).toBe("failed")
  })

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
