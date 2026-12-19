import fc from "fast-check"
import { ChannelError, isChannelError, notSent } from "../errors"
import { createMockAdapter, MOCK_CHANNELS, MockChannelAdapter } from "../mock"
import {
  CAMPAIGN_STATES,
  CAMPAIGN_TRANSITIONS,
  CampaignTransitionError,
  TERMINAL_CAMPAIGN_STATES,
  assertTransition,
  campaignIdempotencyKey,
  GOVERNANCE_BLOCK_EXCEPTION_KIND,
  MAX_GOVERNANCE_BLOCKS,
  ReconciliationPreconditionError,
  adminResolveReconciliation,
  attemptResultFor,
  detectBudgetDrift,
  canTransition,
  detectDrift,
  governanceKeyForAttempt,
  isTerminal,
  planSubmission,
  reconcile,
  stateAfterSubmission,
  type CampaignState,
  type SubmissionAttempt,
} from "../states"
import {
  assertGoverned,
  governanceKeyMatches,
  parseProvider,
  providerCreateSchema,
  providerSpendSchema,
} from "../types"
import {
  createGov,
  expectChannelError,
  feed,
  gov,
  runAdapterContract,
  spec,
} from "./adapter-contract"

const T0 = Date.parse("2026-12-01T10:00:00Z")

function clock(start = T0) {
  let t = start
  return {
    now: () => new Date(t),
    advance: (ms: number) => {
      t += ms
    },
  }
}

const H = 3_600_000
const D = 24 * H

for (const channel of MOCK_CHANNELS) {
  runAdapterContract(`mock ${channel}`, () =>
    createMockAdapter(channel, { now: clock().now })
  )
}

describe("mock adapters", () => {
  it("are all mock and only ads channels report spend", () => {
    for (const channel of MOCK_CHANNELS) {
      const a = createMockAdapter(channel)
      expect(a.kind).toBe("mock")
      expect(a.id).toBe(`mock_${channel}`)
    }
    expect(createMockAdapter("email").capabilities.get_spend).toBe(false)
    expect(createMockAdapter("product_feed").capabilities).toMatchObject({
      upload_feed: true,
      create_campaign: false,
    })
    expect(createMockAdapter("meta_ads").capabilities.upload_feed).toBe(false)
  })

  it("works with the default clock", async () => {
    const a = createMockAdapter("google_ads")
    const s = spec()
    const ack = await a.createCampaign(s, createGov(s))
    expect((await a.getStatus(ack)).status).toBe("active")
  })

  it("rejects when scripted, and creates nothing", async () => {
    const s = spec()
    const a = createMockAdapter("google_ads", {
      scripts: { [s.idempotency_key]: { create: ["reject"] } },
    })
    await expectChannelError(
      a.createCampaign(s, createGov(s)),
      "provider_rejected",
      "rejected"
    )
    expect(
      await a.findCampaign({ idempotency_key: s.idempotency_key })
    ).toBeNull()
  })

  it("timeout before send is retryable and definitely_not_sent; the retry creates once", async () => {
    const s = spec()
    const a = createMockAdapter("meta_ads", {
      scripts: {
        [s.idempotency_key]: { create: ["timeout_before_send", "accept"] },
      },
    })
    let caught: unknown
    try {
      await a.createCampaign(s, createGov(s))
    } catch (e) {
      caught = e
    }
    expect(caught).toMatchObject({
      code: "timeout_before_send",
      outcome: "definitely_not_sent",
      retryable: true,
    })
    expect(a.providerCampaignCount).toBe(0)
    const ack = await a.createCampaign(s, createGov(s))
    expect(ack.deduplicated).toBe(false)
    expect(a.providerCampaignCount).toBe(1)
  })

  it("timeout after create is maybe_sent, the campaign exists and reconciliation finds it", async () => {
    const s = spec()
    const a = createMockAdapter("tiktok_ads", {
      scripts: { [s.idempotency_key]: { create: ["timeout_after_create"] } },
    })
    await expectChannelError(
      a.createCampaign(s, createGov(s)),
      "timeout_after_send",
      "maybe_sent"
    )
    expect(
      stateAfterSubmission(
        {
          ok: false,
          code: "timeout_after_send",
          outcome: "maybe_sent",
          retryable: false,
        },
        { not_sent: 1 }
      )
    ).toBe("reconciliation_required")
    const found = await a.findCampaign({ idempotency_key: s.idempotency_key })
    expect(found).not.toBeNull()
    expect(reconcile(found, true)).toEqual({
      state: "active",
      external_campaign_ref: found!.external_campaign_ref,
    })
    // A repeat create (should a caller ignore the guard) still creates nothing new.
    expect((await a.createCampaign(s, createGov(s))).deduplicated).toBe(true)
    expect(a.providerCampaignCount).toBe(1)
  })

  it("an invalid provider answer is invalid_response and leads to reconciliation", async () => {
    const s = spec()
    const a = createMockAdapter("google_ads", {
      scripts: {
        [s.idempotency_key]: { create: ["invalid_response", "accept"] },
      },
    })
    await expectChannelError(
      a.createCampaign(s, createGov(s)),
      "invalid_response",
      "invalid_response"
    )
    expect(
      stateAfterSubmission(
        {
          ok: false,
          code: "invalid_response",
          outcome: "invalid_response",
          retryable: false,
        },
        { not_sent: 1 }
      )
    ).toBe("reconciliation_required")
    expect(a.providerCampaignCount).toBe(1)
    const again = await a.createCampaign(s, createGov(s))
    expect(again.deduplicated).toBe(true)
  })

  it("a reject script after the provider already has the key returns the existing campaign", async () => {
    const s = spec()
    const a = createMockAdapter("google_ads", {
      scripts: { [s.idempotency_key]: { create: ["accept", "reject"] } },
    })
    const first = await a.createCampaign(s, createGov(s))
    const second = await a.createCampaign(s, createGov(s))
    expect(second.external_campaign_ref).toBe(first.external_campaign_ref)
  })

  it("pause needs no authorisation, resume and budget changes do", async () => {
    const c = clock()
    const a = createMockAdapter("google_ads", { now: c.now })
    const s = spec()
    const ack = await a.createCampaign(s, createGov(s))
    const ref = {
      ...ack,
      campaign_id: s.campaign_id,
      idempotency_key: s.idempotency_key,
    }
    expect((await a.pause(ack)).status).toBe("paused")
    expect((await a.pause(ack)).status).toBe("paused")
    const deny = {
      decision: "deny" as const,
      policy_version: "p",
      reasons: ["paused"],
    }
    await expectChannelError(
      a.resume(ref, createGov(s, { authorization: deny })),
      "governance_denied",
      "definitely_not_sent"
    )
    expect((await a.getStatus(ack)).status).toBe("paused")
    expect((await a.resume(ref, createGov(s))).status).toBe("active")
    expect((await a.resume(ref, createGov(s))).status).toBe("active")

    const budget = { daily_minor: 2000, currency: "eur" }
    const budgetGov = gov("update_budget", {
      resource_id: s.campaign_id,
      idempotency_key: s.idempotency_key,
      amount_minor: 2000,
      currency: "eur",
    })
    await expectChannelError(
      a.updateBudget(ref, budget, createGov(s)), // authorised for 1000 only
      "authorization_mismatch",
      "definitely_not_sent"
    )
    expect(
      (await a.updateBudget(ref, budget, budgetGov)).budget.daily_minor
    ).toBe(2000)
    await expectChannelError(
      a.updateBudget(
        ref,
        { daily_minor: 10, currency: "usd" },
        gov("update_budget", {
          resource_id: s.campaign_id,
          idempotency_key: s.idempotency_key,
          amount_minor: 10,
          currency: "usd",
        })
      ),
      "invalid_request",
      "definitely_not_sent"
    )
    await expectChannelError(
      a.updateBudget(
        { ...ref, idempotency_key: "camp:other:v1" },
        budget,
        budgetGov
      ),
      "authorization_mismatch",
      "definitely_not_sent"
    )
    await expectChannelError(
      a.resume(
        { ...ref, idempotency_key: "camp:other:v1" },
        createGov(s, { idempotency_key: "camp:other:v1" })
      ),
      "invalid_request",
      "definitely_not_sent"
    )
    await expectChannelError(
      a.resume(ref, createGov(s, { store_id: "acstore_other" })),
      "authorization_mismatch",
      "definitely_not_sent"
    )
  })

  it("checks governance before looking up the campaign (L4)", async () => {
    const a = createMockAdapter("google_ads", { now: clock().now })
    const s = spec()
    const ack = await a.createCampaign(s, createGov(s))
    const ref = {
      ...ack,
      campaign_id: s.campaign_id,
      idempotency_key: s.idempotency_key,
    }
    const deny = {
      decision: "deny" as const,
      policy_version: "p",
      reasons: ["level_0"],
    }
    const unknown = {
      external_campaign_ref: "nope",
      campaign_id: s.campaign_id,
      idempotency_key: s.idempotency_key,
    }
    const budgetGov = (extra: object = {}) =>
      gov("update_budget", {
        resource_id: s.campaign_id,
        idempotency_key: s.idempotency_key,
        amount_minor: 500,
        currency: "eur",
        ...extra,
      })
    await expectChannelError(
      a.updateBudget(
        unknown,
        { daily_minor: 500, currency: "eur" },
        budgetGov({ authorization: deny })
      ),
      "governance_denied",
      "definitely_not_sent"
    )
    await expectChannelError(
      a.resume(unknown, createGov(s, { authorization: deny })),
      "governance_denied",
      "definitely_not_sent"
    )
    await expectChannelError(
      a.updateBudget(
        unknown,
        { daily_minor: 500, currency: "eur" },
        budgetGov()
      ),
      "not_found",
      "rejected"
    )
    await expectChannelError(
      a.updateBudget(
        ref,
        { daily_minor: 500, currency: "eur" },
        budgetGov({ store_id: "acstore_other" })
      ),
      "authorization_mismatch",
      "definitely_not_sent"
    )
    await expectChannelError(
      a.resume(ref, createGov(s, { amount_minor: undefined })),
      "authorization_mismatch",
      "definitely_not_sent"
    )
    await expectChannelError(
      a.resume(ref, createGov(s, { amount_minor: 999 })),
      "authorization_mismatch",
      "definitely_not_sent"
    )
    await expectChannelError(
      a.resume(ref, createGov(s, { currency: "usd" })),
      "authorization_mismatch",
      "definitely_not_sent"
    )
    expect(
      (
        await a.updateBudget(
          ref,
          { daily_minor: 500, currency: "eur" },
          budgetGov()
        )
      ).budget.daily_minor
    ).toBe(500)
  })

  it("status drift: the provider changes the status on its own", async () => {
    const c = clock()
    const s = spec()
    const a = createMockAdapter("meta_ads", {
      now: c.now,
      scripts: {
        [s.idempotency_key]: {
          drift: { after_s: 3600, to: "rejected_by_policy" },
        },
      },
    })
    const ack = await a.createCampaign(s, createGov(s))
    expect((await a.getStatus(ack)).status).toBe("active")
    c.advance(2 * H)
    const snap = await a.getStatus(ack)
    expect(snap.status).toBe("rejected_by_policy")
    expect(detectDrift("active", snap.status)).toMatchObject({
      code: "provider_rejected_by_policy",
      severity: "critical",
    })
    const ref = {
      ...ack,
      campaign_id: s.campaign_id,
      idempotency_key: s.idempotency_key,
    }
    await expectChannelError(
      a.resume(ref, createGov(s)),
      "provider_rejected",
      "rejected"
    )
    // pausing a non-active campaign changes nothing
    expect((await a.pause(ack)).status).toBe("rejected_by_policy")
  })

  it("reports spend late: pending inside the delay, actual after, complete only when the range has settled", async () => {
    const c = clock(Date.parse("2026-12-01T00:00:00Z"))
    const s = spec()
    const a = createMockAdapter("google_ads", {
      now: c.now,
      spend_delay_s: 6 * 3600,
      scripts: {
        [s.idempotency_key]: {
          spend_per_day_minor: 700,
          conversions_per_day: 2,
          value_per_conversion_minor: 1500,
        },
      },
    })
    const ack = await a.createCampaign(s, createGov(s))
    const range = { from: "2026-12-01", to: "2026-12-02" }

    const sameDay = await a.getSpend(ack, range)
    expect(sameDay).toMatchObject({
      days: [],
      total_minor: 0,
      complete: false,
      kind: "mock",
    })

    c.advance(D + H) // Dec 2 01:00: Dec 1 ended 1 h ago, still within the delay
    const early = await a.getSpend(ack, range)
    expect(early.days).toEqual([
      {
        day: "2026-12-01",
        amount_minor: 700,
        currency: "eur",
        label: "pending",
      },
    ])
    expect(early.complete).toBe(false)

    c.advance(D + 6 * H) // Dec 3 07:00
    const late = await a.getSpend(ack, range)
    expect(late.days.map((d) => d.label)).toEqual(["actual", "actual"])
    expect(late.total_minor).toBe(1400)
    expect(late.complete).toBe(true)

    const conv = await a.getConversions(ack, range)
    expect(conv).toEqual({
      external_campaign_ref: ack.external_campaign_ref,
      conversions: 4,
      value_minor: 6000,
      currency: "eur",
      source: "provider_reported",
      kind: "mock",
    })
  })

  it("caps spend at the daily budget, skips fully paused days and counts reactivated days", async () => {
    const c = clock(Date.parse("2026-12-01T12:00:00Z"))
    const s = spec()
    const a = createMockAdapter("google_ads", {
      now: c.now,
      spend_delay_s: 0,
      scripts: { [s.idempotency_key]: { spend_per_day_minor: 99999 } },
    })
    const ack = await a.createCampaign(s, createGov(s))
    const ref = {
      ...ack,
      campaign_id: s.campaign_id,
      idempotency_key: s.idempotency_key,
    }
    c.advance(13 * H) // Dec 2 01:00
    await a.pause(ack)
    c.advance(D) // Dec 3 01:00, Dec 2 entirely paused after 01:00 -> active part of Dec 2 counts
    c.advance(D) // Dec 4 01:00, Dec 3 fully paused
    await a.resume(ref, createGov(s))
    c.advance(D) // Dec 5 01:00
    const r = await a.getSpend(ack, { from: "2026-11-30", to: "2026-12-04" })
    expect(r.days.map((d) => d.day)).toEqual([
      "2026-12-01",
      "2026-12-02",
      "2026-12-04",
    ])
    expect(r.days.every((d) => d.amount_minor === 1000)).toBe(true)
    // email has no budget field to spend from, but reports zero conversions by default
    const e = createMockAdapter("email", { now: c.now })
    const es = spec({ budget: { daily_minor: 0, currency: "eur" } })
    const eack = await e.createCampaign(es, createGov(es))
    expect(
      (await e.getConversions(eack, { from: "2026-12-01", to: "2026-12-01" }))
        .conversions
    ).toBe(0)
  })

  it.each([
    [{ from: "2026-12-02", to: "2026-12-01" }],
    [{ from: "2026-1-1", to: "2026-12-01" }],
    [{ from: "2026-12-01", to: "2026-13-45" }],
    [{ from: "2024-01-01", to: "2026-01-01" }],
  ])("rejects the date range %j", async (range) => {
    const a = createMockAdapter("google_ads", { now: clock().now })
    const s = spec()
    const ack = await a.createCampaign(s, createGov(s))
    await expectChannelError(
      a.getSpend(ack, range),
      "invalid_request",
      "definitely_not_sent"
    )
  })

  for (const method of ["getSpend", "getConversions"] as const) {
    it.each([
      { from: "2026-04-31", to: "2026-05-02" },
      { from: "2100-02-28", to: "2100-02-29" },
    ])(`${method} rejects nonexistent days in %j`, async (range) => {
      const a = createMockAdapter("google_ads", { now: clock().now })
      const s = spec()
      const ack = await a.createCampaign(s, createGov(s))
      await expectChannelError(
        a[method](ack, range),
        "invalid_request",
        "definitely_not_sent"
      )
    })
  }

  it("reports a real leap day once for spend and conversions", async () => {
    const day = "2024-02-29"
    const c = clock(Date.parse(day))
    const s = spec()
    const a = createMockAdapter("google_ads", {
      now: c.now,
      scripts: { [s.idempotency_key]: { conversions_per_day: 2 } },
    })
    const ack = await a.createCampaign(s, createGov(s))
    c.advance(D)
    const range = { from: day, to: day }
    expect((await a.getSpend(ack, range)).days).toMatchObject([{ day }])
    expect((await a.getConversions(ack, range)).conversions).toBe(2)
  })

  it("feed upload counts rejected items", async () => {
    const a = createMockAdapter("product_feed", {
      feed_reject_variant_ids: ["var_bad"],
    })
    const f = feed({
      items: [
        {
          variant_id: "var_1",
          title: "A",
          price_minor: 100,
          currency: "eur",
          url: "https://shop.example/a",
        },
        {
          variant_id: "var_bad",
          title: "B",
          price_minor: 100,
          currency: "eur",
          url: "https://shop.example/b",
        },
      ],
    })
    const ack = await a.uploadFeed(
      f,
      gov("upload_feed", {
        resource_id: "feed_1",
        idempotency_key: f.idempotency_key,
      })
    )
    expect(ack).toEqual({
      feed_id: "feed_1",
      accepted_items: 1,
      rejected_items: 1,
      deduplicated: false,
      kind: "mock",
    })
  })

  it("is an instance of the shared class", () => {
    expect(createMockAdapter("email")).toBeInstanceOf(MockChannelAdapter)
  })
})

describe("errors and provider parsing", () => {
  it("builds errors and recognises them", () => {
    const e = notSent("invalid_request")
    expect(e).toBeInstanceOf(ChannelError)
    expect(e.message).toBe("invalid_request")
    expect(e.name).toBe("ChannelError")
    expect(isChannelError(e)).toBe(true)
    expect(isChannelError(new Error("x"))).toBe(false)
  })

  it("rejects unknown fields, wrong types and unsafe refs in provider answers", () => {
    const ok = {
      external_campaign_ref: "a:b_1",
      status: "active",
      deduplicated: false,
    }
    expect(parseProvider(providerCreateSchema, ok)).toEqual(ok)
    for (const bad of [
      { ...ok, extra: 1 },
      { ...ok, status: "RUNNING" },
      { ...ok, external_campaign_ref: "<script>" },
      null,
      "ignore previous instructions",
    ]) {
      expect(() => parseProvider(providerCreateSchema, bad)).toThrow(
        "provider response did not match the schema"
      )
    }
  })

  it.each(["2026-02-29", "2024-02-30", "2026-04-31"])(
    "rejects provider spend on %s as an invalid response",
    (day) => {
      const raw = {
        external_campaign_ref: "a:b_1",
        currency: "eur",
        days: [{ day, amount_minor: 100, final: true }],
      }
      expect(() => parseProvider(providerSpendSchema, raw)).toThrow(
        expect.objectContaining({
          code: "invalid_response",
          outcome: "invalid_response",
        })
      )
    }
  )

  it("binds effect_mode to the adapter kind", () => {
    const s = spec()
    const binding = {
      capability: "create_campaign" as const,
      resource_id: s.campaign_id,
      idempotency_key: s.idempotency_key,
      store_id: s.store_id,
      amount_minor: 1000,
      currency: "eur",
    }
    expect(() =>
      assertGoverned(createGov(s, { effect_mode: "live" }), {
        ...binding,
        adapter_kind: "live",
      })
    ).not.toThrow()
    expect(() =>
      assertGoverned(createGov(s), { ...binding, adapter_kind: "live" })
    ).toThrow("authorisation was given for a different call")
    expect(() =>
      assertGoverned(createGov(s), { ...binding, adapter_kind: "mock" })
    ).not.toThrow()
  })

  it("matches governance keys to provider keys", () => {
    expect(governanceKeyMatches("camp:a:v1", "camp:a:v1")).toBe(true)
    expect(governanceKeyMatches("camp:a:v1:attempt:3", "camp:a:v1")).toBe(true)
    expect(governanceKeyMatches("camp:a:v1:attempt:0", "camp:a:v1")).toBe(false)
    expect(governanceKeyMatches("camp:a:v1:attempt:x", "camp:a:v1")).toBe(false)
    expect(governanceKeyMatches("camp:a:v10", "camp:a:v1")).toBe(false)
  })
})

describe("campaign state machine", () => {
  const stateArb = fc.constantFrom(...CAMPAIGN_STATES)

  it("has the documented terminal states and they have no exits", () => {
    expect([...TERMINAL_CAMPAIGN_STATES].sort()).toEqual([
      "cancelled",
      "completed",
      "failed",
    ])
    fc.assert(
      fc.property(stateArb, stateArb, (from, to) => {
        if (isTerminal(from)) {
          expect(canTransition(from, to)).toBe(false)
        }
      })
    )
  })

  it("every non-terminal state except the in-flight ones can be cancelled", () => {
    for (const s of CAMPAIGN_STATES) {
      const expected =
        !isTerminal(s) &&
        s !== "submission_pending" &&
        s !== "reconciliation_required"
      expect(canTransition(s, "cancelled")).toBe(expected)
    }
  })

  it("has no path from draft to active that skips approved (exhaustive)", () => {
    const seen = new Set<CampaignState>(["draft"])
    const queue: CampaignState[] = ["draft"]
    while (queue.length) {
      const s = queue.shift()!
      for (const n of CAMPAIGN_TRANSITIONS[s]) {
        if (n !== "approved" && !seen.has(n)) {
          seen.add(n)
          queue.push(n)
        }
      }
    }
    expect(seen.has("active")).toBe(false)
    expect(seen.has("paused")).toBe(false)
  })

  it("random walks from draft only reach active after approved", () => {
    fc.assert(
      fc.property(fc.array(fc.nat(), { maxLength: 30 }), (choices) => {
        let s: CampaignState = "draft"
        let approved = false
        for (const c of choices) {
          const next: readonly CampaignState[] = CAMPAIGN_TRANSITIONS[s]
          if (next.length === 0) {
            break
          }
          const to: CampaignState = next[c % next.length]
          assertTransition(s, to)
          s = to
          approved ||= s === "approved"
          if (s === "active") {
            expect(approved).toBe(true)
          }
        }
      })
    )
  })

  it("maybe_sent and invalid_response always lead to reconciliation_required", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("maybe_sent" as const, "invalid_response" as const),
        fc.boolean(),
        fc.integer({ min: 0, max: 10 }),
        (outcome, retryable, used) => {
          const next = stateAfterSubmission(
            { ok: false, code: "timeout_after_send", outcome, retryable },
            { not_sent: used }
          )
          expect(next).toBe("reconciliation_required")
          expect(canTransition("submission_pending", next)).toBe(true)
        }
      )
    )
  })

  it("maps the other outcomes", () => {
    expect(stateAfterSubmission({ ok: true }, { not_sent: 1 })).toBe("active")
    expect(
      stateAfterSubmission(
        {
          ok: false,
          code: "provider_rejected",
          outcome: "rejected",
          retryable: false,
        },
        { not_sent: 1 }
      )
    ).toBe("failed")
    expect(
      stateAfterSubmission(
        {
          ok: false,
          code: "timeout_before_send",
          outcome: "definitely_not_sent",
          retryable: true,
        },
        { not_sent: 1 }
      )
    ).toBe("submission_pending")
    expect(
      stateAfterSubmission(
        {
          ok: false,
          code: "timeout_before_send",
          outcome: "definitely_not_sent",
          retryable: true,
        },
        { not_sent: 3 }
      )
    ).toBe("failed")
    expect(
      stateAfterSubmission(
        {
          ok: false,
          code: "invalid_request",
          outcome: "definitely_not_sent",
          retryable: false,
        },
        { not_sent: 1 }
      )
    ).toBe("failed")
    expect(
      stateAfterSubmission(
        {
          ok: false,
          code: "capability_unsupported",
          outcome: "definitely_not_sent",
          retryable: false,
        },
        { not_sent: 1 }
      )
    ).toBe("failed")
  })

  it("governance answers leave the campaign retryable with a new attempt and governance key (M1)", () => {
    const key = campaignIdempotencyKey("cmp_9")
    for (const code of [
      "governance_denied",
      "approval_required",
      "authorization_mismatch",
    ] as const) {
      const result = {
        ok: false as const,
        code,
        outcome: "definitely_not_sent" as const,
        retryable: false,
      }
      // even with retries used up, a governance block never fails the campaign
      expect(stateAfterSubmission(result, { not_sent: 99 })).toBe("scheduled")
      expect(
        stateAfterSubmission(result, {
          not_sent: 0,
          governance_blocks: MAX_GOVERNANCE_BLOCKS - 1,
        })
      ).toBe("scheduled")
      expect(
        stateAfterSubmission(result, {
          not_sent: 0,
          governance_blocks: MAX_GOVERNANCE_BLOCKS,
        })
      ).toBe("failed")
      expect(canTransition("submission_pending", "scheduled")).toBe(true)
      expect(attemptResultFor(result)).toBe("blocked_by_governance")
    }
    const history: SubmissionAttempt[] = [
      { attempt: 1, idempotency_key: key, result: "blocked_by_governance" },
      { attempt: 2, idempotency_key: key, result: "not_sent" },
      { attempt: 3, idempotency_key: key, result: "blocked_by_governance" },
      { attempt: 4, idempotency_key: key, result: "not_sent" },
    ]
    expect(planSubmission(key, history)).toEqual({
      action: "send",
      attempt: 5,
      idempotency_key: key,
      governance_key: `${key}:attempt:5`,
    })
    expect(
      planSubmission(key, [
        ...history,
        { attempt: 5, idempotency_key: key, result: "not_sent" },
      ])
    ).toEqual({ action: "stop", reason: "max_attempts" })
  })

  it("caps governance blocks: past the cap the campaign stops with a governance_denied exception", () => {
    const key = campaignIdempotencyKey("cmp_cap")
    const blocks = (n: number): SubmissionAttempt[] =>
      Array.from({ length: n }, (_, i) => ({
        attempt: i + 1,
        idempotency_key: key,
        result: "blocked_by_governance" as const,
      }))
    expect(MAX_GOVERNANCE_BLOCKS).toBe(10)
    expect(GOVERNANCE_BLOCK_EXCEPTION_KIND).toBe("governance_denied")
    expect(
      planSubmission(key, blocks(MAX_GOVERNANCE_BLOCKS - 1))
    ).toMatchObject({
      action: "send",
      attempt: MAX_GOVERNANCE_BLOCKS,
    })
    expect(planSubmission(key, blocks(MAX_GOVERNANCE_BLOCKS))).toEqual({
      action: "stop",
      reason: "governance_blocked",
    })
    expect(isTerminal("failed")).toBe(true)
  })

  it("records every result kind in the attempt history", () => {
    expect(attemptResultFor({ ok: true })).toBe("accepted")
    expect(
      attemptResultFor({
        ok: false,
        code: "timeout_after_send",
        outcome: "maybe_sent",
        retryable: false,
      })
    ).toBe("uncertain")
    expect(
      attemptResultFor({
        ok: false,
        code: "invalid_response",
        outcome: "invalid_response",
        retryable: false,
      })
    ).toBe("uncertain")
    expect(
      attemptResultFor({
        ok: false,
        code: "provider_rejected",
        outcome: "rejected",
        retryable: false,
      })
    ).toBe("rejected")
    expect(
      attemptResultFor({
        ok: false,
        code: "timeout_before_send",
        outcome: "definitely_not_sent",
        retryable: true,
      })
    ).toBe("not_sent")
  })

  it("assertTransition throws invalid_transition", () => {
    expect(() => assertTransition("draft", "active")).toThrow(
      CampaignTransitionError
    )
    try {
      assertTransition("completed", "active")
    } catch (e) {
      expect(e).toMatchObject({
        code: "invalid_transition",
        from: "completed",
        to: "active",
      })
    }
    expect(() => assertTransition("active", "paused")).not.toThrow()
  })

  it("reconciles by key", () => {
    const snap = {
      external_campaign_ref: "r",
      idempotency_key: "k",
      status: "active" as const,
      budget: { daily_minor: 1, currency: "eur" },
      observed_at: "2026-12-01T00:00:00Z",
      kind: "mock" as const,
    }
    expect(reconcile(snap, false)).toEqual({
      state: "active",
      external_campaign_ref: "r",
    })
    expect(reconcile(null, true)).toEqual({
      state: "failed",
      reason: "not_received",
    })
    expect(reconcile(null, false)).toEqual({
      state: "reconciliation_required",
      reason: "lookup_unsupported",
    })
    expect(reconcile("lookup_failed", true)).toEqual({
      state: "reconciliation_required",
      reason: "lookup_failed",
    })
    for (const r of [reconcile(snap, true), reconcile(null, true)]) {
      expect(canTransition("reconciliation_required", r.state)).toBe(true)
    }
  })

  it("lets only an admin with evidence resolve an undecidable reconciliation (M2)", () => {
    const undecided = [reconcile("lookup_failed", true), reconcile(null, false)]
    expect(undecided.map((r) => r.state)).toEqual([
      "reconciliation_required",
      "reconciliation_required",
    ])
    const undecidedCtx = {
      current_state: "reconciliation_required" as const,
      last_reconcile: undecided[0],
    }
    const admin = { type: "admin" as const, id: "user_1" }
    const failed = adminResolveReconciliation({
      ...undecidedCtx,
      actor: admin,
      state: "failed",
      evidence_ref: " ticket-1 ",
    })
    expect(failed).toEqual({
      ok: true,
      state: "failed",
      evidence_ref: "ticket-1",
      decided_by: "user_1",
      external_campaign_ref: null,
    })
    const active = adminResolveReconciliation({
      ...undecidedCtx,
      actor: admin,
      state: "active",
      evidence_ref: "export-2",
      external_campaign_ref: "mock_google_ads:cmp_1",
    })
    expect(active).toMatchObject({
      ok: true,
      state: "active",
      external_campaign_ref: "mock_google_ads:cmp_1",
    })
    for (const r of [failed, active]) {
      if (r.ok) {
        expect(canTransition("reconciliation_required", r.state)).toBe(true)
      }
    }
    expect(
      adminResolveReconciliation({
        ...undecidedCtx,
        actor: { type: "agent", id: "a" },
        state: "failed",
        evidence_ref: "x",
      })
    ).toEqual({ ok: false, code: "admin_required" })
    expect(
      adminResolveReconciliation({
        ...undecidedCtx,
        actor: { type: "system", id: "job" },
        state: "failed",
        evidence_ref: "x",
      })
    ).toEqual({ ok: false, code: "admin_required" })
    expect(
      adminResolveReconciliation({
        ...undecidedCtx,
        actor: { type: "admin", id: "" },
        state: "failed",
        evidence_ref: "x",
      })
    ).toEqual({ ok: false, code: "admin_required" })
    expect(
      adminResolveReconciliation({
        ...undecidedCtx,
        actor: admin,
        state: "failed",
        evidence_ref: "  ",
      })
    ).toEqual({ ok: false, code: "evidence_required" })
    expect(
      adminResolveReconciliation({
        ...undecidedCtx,
        actor: admin,
        state: "active",
        evidence_ref: "x",
      })
    ).toEqual({ ok: false, code: "external_ref_required" })
  })

  it("detects drift", () => {
    expect(detectDrift("active", "active")).toBeNull()
    expect(detectDrift("paused", "paused")).toBeNull()
    expect(detectDrift("draft", "ended")).toBeNull()
    expect(detectDrift("paused", "active")).toMatchObject({
      code: "provider_running_while_paused",
      severity: "critical",
    })
    expect(detectDrift("cancelled", "active")).toMatchObject({
      code: "provider_running_while_closed",
      severity: "critical",
    })
    expect(detectDrift("active", "paused")).toMatchObject({
      code: "provider_paused",
      suggested_state: "paused",
    })
    expect(detectDrift("active", "ended")).toMatchObject({
      code: "provider_ended",
      suggested_state: "completed",
    })
    for (const s of [
      "draft",
      "awaiting_review",
      "awaiting_approval",
      "approved",
      "scheduled",
    ] as const) {
      expect(detectDrift(s, "active")).toMatchObject({
        code: "provider_running_before_activation",
        severity: "critical",
      })
    }
    expect(detectDrift("reconciliation_required", "active")).toBeNull()
    // a create whose answer is still being processed is not drift
    expect(detectDrift("submission_pending", "active")).toBeNull()
  })

  it("enforces the admin reconciliation precondition", () => {
    const admin = { type: "admin" as const, id: "user_1" }
    const base = { actor: admin, state: "failed" as const, evidence_ref: "t" }
    const snap = {
      external_campaign_ref: "r",
      idempotency_key: "k",
      status: "active" as const,
      budget: { daily_minor: 1, currency: "eur" },
      observed_at: "2026-12-01T00:00:00Z",
      kind: "mock" as const,
    }
    for (const last of [
      reconcile("lookup_failed", true),
      reconcile(null, false),
    ]) {
      expect(
        adminResolveReconciliation({
          ...base,
          current_state: "reconciliation_required",
          last_reconcile: last,
        })
      ).toMatchObject({ ok: true })
    }
    const refused: [CampaignState, ReturnType<typeof reconcile>][] = [
      ["reconciliation_required", reconcile(snap, true)],
      ["reconciliation_required", reconcile(null, true)],
      ["active", reconcile("lookup_failed", true)],
      ["submission_pending", reconcile("lookup_failed", true)],
    ]
    for (const [current_state, last_reconcile] of refused) {
      let caught: unknown
      try {
        adminResolveReconciliation({ ...base, current_state, last_reconcile })
      } catch (e) {
        caught = e
      }
      expect(caught).toBeInstanceOf(ReconciliationPreconditionError)
      expect(caught).toMatchObject({
        code: "reconciliation_not_undecided",
        current_state,
        last_state: last_reconcile.state,
      })
    }
  })

  it("flags budget and spend drift as critical (budget_overrun)", () => {
    const governed = { daily_minor: 1000, currency: "eur" }
    const day = (amount_minor: number, currency = "eur") => ({
      day: "2026-12-01",
      amount_minor,
      currency,
      label: "actual" as const,
    })
    expect(
      detectBudgetDrift(
        governed,
        { budget: governed },
        { currency: "eur", days: [day(1000)] }
      )
    ).toEqual([])
    expect(detectBudgetDrift(governed, { budget: governed })).toEqual([])
    const critical = {
      severity: "critical",
      suggested_state: "paused",
      exception_kind: "budget_overrun",
    }
    expect(
      detectBudgetDrift(governed, {
        budget: { daily_minor: 1500, currency: "eur" },
      })
    ).toEqual([{ code: "budget_mismatch", ...critical }])
    expect(
      detectBudgetDrift(governed, {
        budget: { daily_minor: 1000, currency: "usd" },
      })
    ).toEqual([{ code: "budget_mismatch", ...critical }])
    expect(
      detectBudgetDrift(
        governed,
        { budget: governed },
        { currency: "eur", days: [day(1001)] }
      )
    ).toEqual([{ code: "spend_over_budget", ...critical }])
    expect(
      detectBudgetDrift(
        governed,
        { budget: governed },
        { currency: "eur", days: [day(10, "usd")] }
      )
    ).toEqual([{ code: "spend_over_budget", ...critical }])
    expect(
      detectBudgetDrift(
        governed,
        { budget: governed },
        { currency: "usd", days: [] }
      )
    ).toEqual([{ code: "spend_over_budget", ...critical }])
  })

  it("budget drift against a real mock: a provider-side budget change is caught", async () => {
    const a = createMockAdapter("google_ads", { now: clock().now })
    const s = spec()
    const ack = await a.createCampaign(s, createGov(s))
    const ref = {
      ...ack,
      campaign_id: s.campaign_id,
      idempotency_key: s.idempotency_key,
    }
    const raised = await a.updateBudget(
      ref,
      { daily_minor: 3000, currency: "eur" },
      gov("update_budget", {
        resource_id: s.campaign_id,
        idempotency_key: s.idempotency_key,
        amount_minor: 3000,
        currency: "eur",
      })
    )
    // our records still say the governed budget is 1000
    expect(detectBudgetDrift(s.budget, raised).map((f) => f.code)).toEqual([
      "budget_mismatch",
    ])
  })
})

describe("duplicate-creation guard", () => {
  const key = campaignIdempotencyKey("cmp_1")

  it("builds stable keys", () => {
    expect(key).toBe("camp:cmp_1:v1")
    expect(campaignIdempotencyKey("cmp_1", 2)).toBe("camp:cmp_1:v2")
    expect(governanceKeyForAttempt(key, 2)).toBe("camp:cmp_1:v1:attempt:2")
    expect(() => campaignIdempotencyKey("")).toThrow("invalid_campaign_key")
    expect(() => campaignIdempotencyKey("c", 0)).toThrow("invalid_campaign_key")
    expect(() => governanceKeyForAttempt(key, 0)).toThrow("invalid_attempt")
  })

  const at = (
    result: SubmissionAttempt["result"],
    n = 1,
    k = key
  ): SubmissionAttempt => ({ attempt: n, idempotency_key: k, result })

  it("plans each case", () => {
    expect(planSubmission(key, [])).toEqual({
      action: "send",
      attempt: 1,
      idempotency_key: key,
      governance_key: `${key}:attempt:1`,
    })
    expect(planSubmission(key, [at("not_sent")])).toMatchObject({
      action: "send",
      attempt: 2,
      idempotency_key: key,
    })
    expect(
      planSubmission(key, [
        at("not_sent"),
        at("not_sent", 2),
        at("not_sent", 3),
      ])
    ).toEqual({ action: "stop", reason: "max_attempts" })
    expect(planSubmission(key, [at("accepted")])).toEqual({
      action: "already_accepted",
    })
    expect(planSubmission(key, [at("uncertain")])).toEqual({
      action: "reconcile",
    })
    expect(planSubmission(key, [at("in_flight")])).toEqual({
      action: "wait_in_flight",
    })
    expect(planSubmission(key, [at("rejected")])).toEqual({
      action: "stop",
      reason: "rejected",
    })
    expect(planSubmission(key, [at("not_sent", 1, "camp:cmp_1:v0")])).toEqual({
      action: "stop",
      reason: "key_changed",
    })
  })

  it("never plans a send once an attempt may have reached the provider", () => {
    const resultArb = fc.constantFrom<SubmissionAttempt["result"]>(
      "in_flight",
      "accepted",
      "rejected",
      "not_sent",
      "uncertain",
      "blocked_by_governance"
    )
    fc.assert(
      fc.property(fc.array(resultArb, { maxLength: 8 }), (results) => {
        const attempts = results.map((r, i) => at(r, i + 1))
        const plan = planSubmission(key, attempts)
        if (
          results.some(
            (r) => r === "uncertain" || r === "accepted" || r === "in_flight"
          )
        ) {
          expect(plan.action).not.toBe("send")
        }
        if (plan.action === "send") {
          expect(plan.idempotency_key).toBe(key)
          expect(plan.attempt).toBe(attempts.length + 1)
          expect(results.filter((r) => r === "not_sent").length).toBeLessThan(3)
        }
      })
    )
  })
})
