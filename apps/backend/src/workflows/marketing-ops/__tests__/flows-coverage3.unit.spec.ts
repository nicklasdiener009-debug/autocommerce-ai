import { ChannelError } from "../../../lib/marketing-channels/errors"
import { EXCEPTION_PORT_KEY } from "../../../lib/ops/exception-port"
import { GOVERNANCE_PORT_KEY } from "../../../lib/ops/governance-port"
import { MARKETING_OPS_MODULE } from "../../../modules/marketing-ops"
import {
  activateFlow,
  adminReconcileFlow,
  reconcileFlow,
  syncCampaignFlow,
  createCreativeFlow,
  createPlanFlow,
  experimentFlow,
  pauseFlow,
  recommendationsFlow,
  recordClaimFlow,
  resumeFlow,
  setAudienceFlow,
  signupFlow,
  spendOf,
  stepCampaign,
  STALE_IN_FLIGHT_MS,
  suppressFlow,
  unsubscribeFlow,
  updateBudgetFlow,
  type FlowCtx,
} from "../flows"
import {
  MARKETING_ADAPTERS_KEY,
  MARKETING_MAILER_KEY,
  MARKETING_PRODUCT_FACTS_KEY,
  MARKETING_VALIDATION_FACTS_KEY,
  MockMailOutbox,
} from "../sources"

const NOW = new Date("2026-03-10T12:00:00Z")
const ADMIN = { type: "admin", id: "u1" } as const

function campaign(over: Record<string, unknown> = {}): any {
  return {
    id: "c1",
    store_id: "s1",
    plan_id: "p1",
    channel: "meta_ads",
    market: "nl",
    name: "n",
    status: "scheduled",
    version: 1,
    provider_key: "key1",
    external_campaign_ref: null,
    adapter_id: "mock_meta_ads",
    kind: "mock",
    daily_minor: 1000,
    currency: "eur",
    start_day: "2026-03-10",
    end_day: "2026-03-12",
    creative_ids: [],
    audience: null,
    attempts: [],
    governance_seq: 0,
    budget_versions: [],
    last_reconcile: null,
    approval_request_id: null,
    reviewed_by: null,
    approved_by: null,
    approved_at: null,
    created_by: "u1",
    status_changed_at: new Date(NOW.getTime() - 1000),
    created_at: NOW,
    ...over,
  }
}

/** Minimal in-memory stand-in for the marketing_ops module service. */
function fakeOps(initial: any) {
  const state = { c: initial, events: [] as any[], proposals: [] as any[] }
  const svc: any = {
    state,
    getCampaign: jest.fn(async () => state.c),
    getPlan: jest.fn(async () => ({
      id: "p1",
      product_id: "prod1",
      created_at: new Date("2026-03-01T00:00:00Z"),
      economics: {
        data_observed_at: "2026-03-05T00:00:00Z",
        break_even_cac_minor: 500,
        break_even_roas_bp: 20000,
      },
    })),
    applyCampaign: jest.fn(async (_s: string, _id: string, a: any) => {
      if (a.expect_status && a.expect_status !== state.c.status)
        throw new Error("stale status")
      if (
        a.expect_governance_seq !== undefined &&
        a.expect_governance_seq !== state.c.governance_seq
      )
        throw new Error("stale governance seq")
      state.c = {
        ...state.c,
        ...(a.patch ?? {}),
        ...(a.to ? { status: a.to, status_changed_at: NOW } : {}),
      }
      state.events.push(a.event)
      return state.c
    }),
    recordCampaignEvent: jest.fn(async (_s: string, _id: string, e: any) => {
      state.events.push(e)
    }),
    creativesOfPlan: jest.fn(async () => []),
    findCampaigns: jest.fn(async () => ({ campaigns: [] })),
    consentStatuses: jest.fn(async () => new Map()),
    suppressedKeys: jest.fn(async () => new Set()),
  }
  return svc
}

type Adapter = Record<string, jest.Mock> & { kind: "mock" | "live" }
function adapter(over: Partial<Adapter> = {}): Adapter {
  return {
    kind: "mock",
    createCampaign: jest.fn(async () => ({ external_campaign_ref: "ext1" })),
    pause: jest.fn(async () => undefined),
    resume: jest.fn(async () => undefined),
    updateBudget: jest.fn(async () => undefined),
    ...over,
  } as never
}

function setup(opts: {
  campaign?: Record<string, unknown>
  adapter?: Adapter | null
  governance?: unknown
  exceptions?: unknown
  extra?: Record<string, unknown>
}) {
  const svc = fakeOps(campaign(opts.campaign))
  const a = opts.adapter === undefined ? adapter() : opts.adapter
  const outbox = new MockMailOutbox()
  const gov =
    opts.governance === undefined
      ? {
          authorize: jest.fn(async () => ({
            decision: "allow",
            policy_version: "v1",
          })),
          confirm: jest.fn(async () => undefined),
          isPaused: jest.fn(async () => false),
        }
      : (opts.governance as any)
  const map: Record<string, unknown> = {
    [MARKETING_OPS_MODULE]: svc,
    [MARKETING_ADAPTERS_KEY]: {
      get: () => a,
      keyLookupGuaranteed: () => true,
    },
    [MARKETING_MAILER_KEY]: outbox,
    ...(gov ? { [GOVERNANCE_PORT_KEY]: gov } : {}),
    ...(opts.exceptions ? { [EXCEPTION_PORT_KEY]: opts.exceptions } : {}),
    ...(opts.extra ?? {}),
  }
  const container = {
    resolve: (k: string) => {
      if (!(k in map)) throw new Error(`not registered: ${k}`)
      return map[k]
    },
  }
  const ctx: FlowCtx = { container, store_id: "s1", actor: ADMIN, now: NOW }
  return { svc, a: a as Adapter, gov, outbox, ctx }
}

describe("activateFlow: governance and provider outcomes", () => {
  it("activates through governance, passes the authorization to the adapter and confirms success", async () => {
    const { svc, a, gov, ctx } = setup({})
    const r = await activateFlow(ctx, "c1")
    expect(r.outcome).toBe("active")
    expect(r.campaign.status).toBe("active")
    expect(r.campaign.external_campaign_ref).toBe("ext1")
    // Governance saw a simulation request for the reserved window (3 days x 1000).
    const req = gov.authorize.mock.calls[0][0]
    expect(req).toMatchObject({
      action: "campaign.activate",
      effect_mode: "simulation",
      amount_minor: 3000,
      currency: "eur",
    })
    // The adapter got the authorization it must verify (defence in depth).
    expect(a.createCampaign.mock.calls[0][1]).toMatchObject({
      authorization: { decision: "allow" },
    })
    expect(gov.confirm).toHaveBeenCalledWith(
      { idempotency_key: expect.any(String) },
      { status: "succeeded" }
    )
    expect(svc.state.c.budget_versions).toHaveLength(1)
    expect(svc.state.c.budget_versions[0].state).toBe("committed")
    expect(svc.state.c.attempts[0].result).toBe("accepted")
  })

  it("is idempotent for an already active campaign and refuses wrong states", async () => {
    const active = setup({ campaign: { status: "active" } })
    expect((await activateFlow(active.ctx, "c1")).outcome).toBe(
      "already_active"
    )
    expect(active.gov.authorize).not.toHaveBeenCalled()
    for (const status of ["draft", "paused", "failed", "cancelled"]) {
      const s = setup({ campaign: { status } })
      await expect(activateFlow(s.ctx, "c1")).rejects.toMatchObject({
        code: "invalid_transition",
        status: 409,
      })
      expect(s.a.createCampaign).not.toHaveBeenCalled()
    }
  })

  it("fails closed without a governance binding: nothing reaches the adapter", async () => {
    const { a, svc, ctx } = setup({ governance: null })
    const r = await activateFlow(ctx, "c1")
    expect(r.outcome).toBe("blocked")
    expect(a.createCampaign).not.toHaveBeenCalled()
    expect(svc.state.c.status).toBe("scheduled")
    expect(svc.state.c.attempts[0].result).toBe("blocked_by_governance")
    expect(svc.state.c.budget_versions).toEqual([])
  })

  it("does not call the adapter or confirm when governance denies or requires approval", async () => {
    for (const auth of [
      { decision: "deny", policy_version: "v", reasons: ["over_cap"] },
      {
        decision: "require_approval",
        policy_version: "v",
        reasons: ["high_risk"],
        approval_request_id: "ar1",
      },
    ]) {
      const gov = {
        authorize: jest.fn(async () => auth),
        confirm: jest.fn(),
        isPaused: jest.fn(),
      }
      const { a, svc, ctx } = setup({ governance: gov })
      const r = await activateFlow(ctx, "c1")
      expect(r.outcome).toBe("blocked")
      expect(a.createCampaign).not.toHaveBeenCalled()
      expect(gov.confirm).not.toHaveBeenCalled()
      expect(svc.state.c.status).toBe("scheduled")
      if (auth.decision === "require_approval")
        expect(svc.state.c.approval_request_id).toBe("ar1")
    }
  })

  it("opens a governance_denied exception once the block cap is reached", async () => {
    const open = jest.fn(async (_e: unknown) => ({ id: "e1" }))
    const gov = {
      authorize: jest.fn(async () => ({
        decision: "deny",
        policy_version: "v",
        reasons: ["no"],
      })),
      confirm: jest.fn(),
      isPaused: jest.fn(),
    }
    const attempts = Array.from({ length: 9 }, (_, i) => ({
      attempt: i + 1,
      idempotency_key: "key1",
      result: "blocked_by_governance",
    }))
    const { svc, ctx } = setup({
      governance: gov,
      exceptions: { open },
      campaign: { attempts },
    })
    const r = await activateFlow(ctx, "c1")
    expect(r.outcome).toBe("failed")
    expect(svc.state.c.status).toBe("failed")
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.calls[0][0]).toMatchObject({
      kind: "governance_denied",
      severity: "high",
      store_id: "s1",
      subject_id: "c1",
      approval_required: true,
    })
    // At the cap the next call is refused outright.
    const again = setup({
      governance: gov,
      campaign: {
        attempts: [
          ...attempts,
          {
            attempt: 10,
            idempotency_key: "key1",
            result: "blocked_by_governance",
          },
        ],
      },
    })
    await expect(activateFlow(again.ctx, "c1")).rejects.toMatchObject({
      code: "submission_stopped",
    })
  })

  it("a maybe-sent timeout goes to reconciliation with an uncertain budget version, and is never resent", async () => {
    const a = adapter({
      createCampaign: jest.fn(async () => {
        throw new ChannelError("timeout_after_send", "maybe_sent", false)
      }),
    })
    const { gov, svc, ctx } = setup({ adapter: a })
    const r = await activateFlow(ctx, "c1")
    expect(r.outcome).toBe("reconciliation_required")
    expect(gov.confirm).toHaveBeenCalledWith(expect.anything(), {
      status: "uncertain",
    })
    expect(svc.state.c.budget_versions[0].state).toBe("uncertain")
    expect(svc.state.c.attempts[0].result).toBe("uncertain")
    // A retry of activation is refused: reconcile first.
    svc.state.c = { ...svc.state.c, status: "scheduled" }
    await expect(activateFlow(ctx, "c1")).rejects.toMatchObject({
      code: "reconciliation_required",
    })
    expect(a.createCampaign).toHaveBeenCalledTimes(1)
  })

  it("an unexpected (non-channel) error is treated as maybe sent", async () => {
    const a = adapter({
      createCampaign: jest.fn(async () => {
        throw new Error("socket hang up")
      }),
    })
    const { svc, ctx } = setup({ adapter: a })
    expect((await activateFlow(ctx, "c1")).outcome).toBe(
      "reconciliation_required"
    )
    expect(svc.state.c.status).toBe("reconciliation_required")
  })

  it("a provider rejection fails the campaign and confirms failed without a budget version", async () => {
    const a = adapter({
      createCampaign: jest.fn(async () => {
        throw new ChannelError("provider_rejected", "rejected", false)
      }),
    })
    const { gov, svc, ctx } = setup({ adapter: a })
    const r = await activateFlow(ctx, "c1")
    expect(r.outcome).toBe("failed")
    expect(gov.confirm).toHaveBeenCalledWith(expect.anything(), {
      status: "failed",
    })
    expect(svc.state.c.budget_versions).toEqual([])
  })

  it("a retryable not-sent error leaves the claim retryable", async () => {
    const a = adapter({
      createCampaign: jest.fn(async () => {
        throw new ChannelError(
          "timeout_before_send",
          "definitely_not_sent",
          true
        )
      }),
    })
    const { svc, ctx } = setup({ adapter: a })
    const r = await activateFlow(ctx, "c1")
    expect(r.outcome).toBe("retry")
    expect(svc.state.c.status).toBe("submission_pending")
    expect(svc.state.c.attempts[0].result).toBe("not_sent")
  })

  it("refuses an in-flight submission, and reconciles one older than the stale window instead of resending", async () => {
    const inflight = [
      { attempt: 1, idempotency_key: "key1", result: "in_flight" },
    ]
    const fresh = setup({
      campaign: { status: "submission_pending", attempts: inflight },
    })
    await expect(activateFlow(fresh.ctx, "c1")).rejects.toMatchObject({
      code: "submission_in_flight",
    })
    const stale = setup({
      campaign: {
        status: "submission_pending",
        attempts: inflight,
        status_changed_at: new Date(NOW.getTime() - STALE_IN_FLIGHT_MS - 1),
      },
    })
    const r = await activateFlow(stale.ctx, "c1")
    expect(r.outcome).toBe("reconciliation_required")
    expect(stale.svc.state.c.attempts[0].result).toBe("uncertain")
    expect(stale.a.createCampaign).not.toHaveBeenCalled()
    // A scheduled campaign with a stale in-flight attempt is still never resent.
    const sched = setup({
      campaign: { status: "scheduled", attempts: inflight },
    })
    await expect(activateFlow(sched.ctx, "c1")).rejects.toMatchObject({
      code: "submission_in_flight",
    })
  })

  it("does not resend when an earlier attempt was accepted or the key changed", async () => {
    const accepted = setup({
      campaign: {
        attempts: [{ attempt: 1, idempotency_key: "key1", result: "accepted" }],
      },
    })
    expect((await activateFlow(accepted.ctx, "c1")).outcome).toBe(
      "already_active"
    )
    const changed = setup({
      campaign: {
        attempts: [
          { attempt: 1, idempotency_key: "other", result: "not_sent" },
        ],
      },
    })
    await expect(activateFlow(changed.ctx, "c1")).rejects.toMatchObject({
      code: "submission_stopped",
    })
    expect(accepted.a.createCampaign).not.toHaveBeenCalled()
    expect(changed.a.createCampaign).not.toHaveBeenCalled()
  })

  it("refuses an ended window and a missing adapter before claiming anything", async () => {
    const ended = setup({ campaign: { end_day: "2026-03-09" } })
    await expect(activateFlow(ended.ctx, "c1")).rejects.toMatchObject({
      code: "campaign_window_passed",
    })
    const none = setup({ adapter: null })
    await expect(activateFlow(none.ctx, "c1")).rejects.toMatchObject({
      code: "adapter_unavailable",
    })
    expect(ended.svc.applyCampaign).not.toHaveBeenCalled()
    expect(none.svc.applyCampaign).not.toHaveBeenCalled()
  })

  it("marks a non-mock adapter's request as live", async () => {
    const { gov, ctx } = setup({
      adapter: adapter({ kind: "live" as const } as never),
    })
    await activateFlow(ctx, "c1")
    expect(gov.authorize.mock.calls[0][0].effect_mode).toBe("live")
  })

  it("bounds the reservation to the remaining window when the campaign already started", async () => {
    const { gov, ctx } = setup({
      campaign: { start_day: "2026-03-01", end_day: "2026-03-10" },
    })
    await activateFlow(ctx, "c1")
    expect(gov.authorize.mock.calls[0][0].amount_minor).toBe(1000)
    expect(gov.authorize.mock.calls[0][0].params).toMatchObject({
      from: "2026-03-10",
      to: "2026-03-10",
    })
  })

  describe("e-mail campaigns", () => {
    const emailCampaign = {
      channel: "email",
      adapter_id: "mock_email",
      audience: { eligible: ["k1", "k2"] },
    }

    it("re-checks consent and suppression right before sending and mails only the eligible", async () => {
      const { svc, outbox, ctx } = setup({ campaign: emailCampaign })
      svc.consentStatuses.mockResolvedValue(
        new Map([
          ["k1", "confirmed"],
          ["k2", "withdrawn"],
        ])
      )
      const r = await activateFlow(ctx, "c1")
      expect(r.outcome).toBe("active")
      expect(r.mock_sends).toBe(1)
      expect(outbox.sent.map((m) => m.subject_key)).toEqual(["k1"])
      expect(outbox.sent[0]).toMatchObject({
        template: "campaign",
        campaign_id: "c1",
        kind: "mock",
      })
      expect(svc.state.c.audience).toMatchObject({ final_eligible_count: 1 })
    })

    it("refuses to activate when nobody has a confirmed consent", async () => {
      const { svc, a, ctx } = setup({ campaign: emailCampaign })
      await expect(activateFlow(ctx, "c1")).rejects.toMatchObject({
        code: "no_eligible_recipients",
      })
      expect(a.createCampaign).not.toHaveBeenCalled()
      expect(svc.applyCampaign).not.toHaveBeenCalled()
    })

    it("a suppressed address is never mailed even with a confirmed consent", async () => {
      const { svc, ctx } = setup({ campaign: emailCampaign })
      svc.consentStatuses.mockResolvedValue(new Map([["k1", "confirmed"]]))
      svc.suppressedKeys.mockResolvedValue(new Set(["k1"]))
      await expect(activateFlow(ctx, "c1")).rejects.toMatchObject({
        code: "no_eligible_recipients",
      })
    })

    it("sends no mail when governance blocks", async () => {
      const gov = {
        authorize: jest.fn(async () => ({
          decision: "deny",
          policy_version: "v",
          reasons: [],
        })),
        confirm: jest.fn(),
        isPaused: jest.fn(),
      }
      const { svc, outbox, ctx } = setup({
        campaign: emailCampaign,
        governance: gov,
      })
      svc.consentStatuses.mockResolvedValue(new Map([["k1", "confirmed"]]))
      const r = await activateFlow(ctx, "c1")
      expect(r.mock_sends).toBeUndefined()
      expect(outbox.sent).toEqual([])
    })
  })
})

describe("pause, budget change and resume", () => {
  const active = {
    status: "active",
    external_campaign_ref: "ext1",
    budget_versions: [
      {
        n: 1,
        governance_key: "g",
        from: "2026-03-10",
        to: "2026-03-12",
        daily_minor: 1000,
        currency: "eur",
        reserved_minor: 3000,
        state: "committed",
        confirmed_minor: null,
        closed_on: null,
      },
    ],
  }

  it("pause needs no governance, calls the adapter and closes the open version", async () => {
    const { a, gov, svc, ctx } = setup({ campaign: active, governance: null })
    const out = await pauseFlow(ctx, "c1", "emergency")
    expect(out.status).toBe("paused")
    expect(a.pause).toHaveBeenCalledWith({ external_campaign_ref: "ext1" })
    expect(gov).toBeNull()
    expect(svc.state.events.at(-1)).toMatchObject({
      type: "campaign.pause",
      data: { reason: "emergency" },
    })
    expect(out.budget_versions[0].to <= "2026-03-10").toBe(true)
  })

  it("pause refuses anything but an active campaign, and keeps state when the adapter fails", async () => {
    const wrong = setup({ campaign: { status: "paused" } })
    await expect(pauseFlow(wrong.ctx, "c1")).rejects.toMatchObject({
      code: "invalid_transition",
    })
    const a = adapter({
      pause: jest.fn(async () => {
        throw new Error("down")
      }),
    })
    const s = setup({ campaign: active, adapter: a })
    await expect(pauseFlow(s.ctx, "c1")).rejects.toThrow("down")
    expect(s.svc.state.c.status).toBe("active")
  })

  it("budget change is governed: denial is a 403 that carries the authorization and calls no adapter", async () => {
    const gov = {
      authorize: jest.fn(async () => ({
        decision: "require_approval",
        policy_version: "v",
        reasons: ["r"],
        approval_request_id: "ar9",
      })),
      confirm: jest.fn(),
      isPaused: jest.fn(),
    }
    const { a, svc, ctx } = setup({ campaign: active, governance: gov })
    await expect(
      updateBudgetFlow(ctx, "c1", { daily_minor: 5000 })
    ).rejects.toMatchObject({
      code: "approval_required",
      status: 403,
      authorization: { approval_request_id: "ar9" },
    })
    expect(a.updateBudget).not.toHaveBeenCalled()
    expect(gov.confirm).not.toHaveBeenCalled()
    expect(svc.state.c.daily_minor).toBe(1000)
    expect(svc.state.events.map((e: any) => e.type)).toEqual([
      "budget_change.claimed",
      "budget_change.blocked",
    ])
    // Deny maps to governance_denied.
    gov.authorize.mockResolvedValue({
      decision: "deny",
      policy_version: "v",
      reasons: [],
    } as never)
    await expect(
      updateBudgetFlow(ctx, "c1", { daily_minor: 5000 })
    ).rejects.toMatchObject({ code: "governance_denied" })
  })

  it("budget change applies the new daily budget, version and key", async () => {
    const { a, gov, svc, ctx } = setup({ campaign: active })
    const out = await updateBudgetFlow(ctx, "c1", { daily_minor: 5000 })
    expect(out.daily_minor).toBe(5000)
    expect(out.governance_seq).toBe(1)
    expect(a.updateBudget).toHaveBeenCalledTimes(1)
    expect(gov.authorize.mock.calls[0][0]).toMatchObject({
      idempotency_key: "key1:attempt:1",
      params: { purpose: "budget_change", daily_minor: 5000 },
    })
    // The old version is cut off the day before the new one starts.
    expect(out.budget_versions).toHaveLength(2)
    expect(out.budget_versions[1]).toMatchObject({ daily_minor: 5000 })
    expect(svc.state.events.at(-1).type).toBe("budget_change.done")
  })

  it("budget change on a campaign without a provider reference or not active is refused", async () => {
    const noRef = setup({ campaign: { status: "active" } })
    await expect(
      updateBudgetFlow(noRef.ctx, "c1", { daily_minor: 1 })
    ).rejects.toMatchObject({ code: "invalid_transition" })
    const paused = setup({ campaign: { status: "paused" } })
    await expect(
      updateBudgetFlow(paused.ctx, "c1", { daily_minor: 1 })
    ).rejects.toMatchObject({ code: "invalid_transition" })
  })

  it("provider uncertainty on a governed call is reported and confirmed uncertain; a clean rejection is failed", async () => {
    for (const [err, confirm, code] of [
      [
        new ChannelError("timeout_after_send", "maybe_sent", false),
        "uncertain",
        "provider_uncertain",
      ],
      [
        new ChannelError("invalid_response", "invalid_response", false),
        "uncertain",
        "provider_uncertain",
      ],
      [
        new ChannelError("provider_rejected", "rejected", false),
        "failed",
        "provider_failed",
      ],
    ] as const) {
      const a = adapter({
        updateBudget: jest.fn(async () => {
          throw err
        }),
      })
      const { gov, svc, ctx } = setup({ campaign: active, adapter: a })
      await expect(
        updateBudgetFlow(ctx, "c1", { daily_minor: 5000 })
      ).rejects.toMatchObject({ code, status: 409 })
      expect(gov.confirm).toHaveBeenCalledWith(expect.anything(), {
        status: confirm,
      })
      // The budget did not change on failure.
      expect(svc.state.c.daily_minor).toBe(1000)
      expect(svc.state.events.at(-1).type).toBe("budget_change.failed")
    }
  })

  it("resume is governed too and reactivates only a paused campaign", async () => {
    const paused = { ...active, status: "paused" }
    const { a, svc, ctx } = setup({ campaign: paused })
    const out = await resumeFlow(ctx, "c1")
    expect(out.status).toBe("active")
    expect(a.resume).toHaveBeenCalledTimes(1)
    expect(svc.state.events.at(-1).type).toBe("resume.done")
    const wrong = setup({ campaign: active })
    await expect(resumeFlow(wrong.ctx, "c1")).rejects.toMatchObject({
      code: "invalid_transition",
    })
    const denied = setup({ campaign: paused, governance: null })
    await expect(resumeFlow(denied.ctx, "c1")).rejects.toMatchObject({
      code: "governance_denied",
    })
    expect(denied.a.resume).not.toHaveBeenCalled()
    // Past the end day nothing is resumed or authorised.
    const late = setup({ campaign: { ...paused, end_day: "2026-03-09" } })
    await expect(resumeFlow(late.ctx, "c1")).rejects.toMatchObject({
      code: "campaign_window_passed",
    })
    expect(late.gov.authorize).not.toHaveBeenCalled()
  })

  it("a concurrent governed call loses on the reserved sequence number", async () => {
    const { svc, a, gov, ctx } = setup({ campaign: active })
    svc.getCampaign.mockResolvedValueOnce({ ...svc.state.c, governance_seq: 4 })
    // The stored row has moved on (seq 0 vs the stale read of 4).
    await expect(
      updateBudgetFlow(ctx, "c1", { daily_minor: 5000 })
    ).rejects.toThrow("stale governance seq")
    expect(gov.authorize).not.toHaveBeenCalled()
    expect(a.updateBudget).not.toHaveBeenCalled()
  })
})

describe("stepCampaign", () => {
  it("walks the human steps and records the approver", async () => {
    const { svc, ctx } = setup({ campaign: { status: "draft" } })
    await stepCampaign(ctx, "c1", "submit")
    svc.creativesOfPlan.mockResolvedValue([])
    await stepCampaign(ctx, "c1", "review")
    const approved = await stepCampaign(ctx, "c1", "approve")
    expect(approved.approved_by).toBe("u1")
    expect(approved.approved_at).toEqual(NOW)
    expect((await stepCampaign(ctx, "c1", "schedule")).status).toBe("scheduled")
  })

  it("rejects out-of-order steps", async () => {
    const { ctx } = setup({ campaign: { status: "draft" } })
    await expect(stepCampaign(ctx, "c1", "approve")).rejects.toMatchObject({
      code: "invalid_transition",
    })
    await expect(stepCampaign(ctx, "c1", "schedule")).rejects.toMatchObject({
      code: "invalid_transition",
    })
  })

  it("review and approve need a signed-in admin, not an agent or system actor", async () => {
    for (const [status, step] of [
      ["awaiting_review", "review"],
      ["awaiting_approval", "approve"],
    ] as const) {
      const { svc, ctx } = setup({ campaign: { status } })
      for (const type of ["agent", "system"] as const) {
        await expect(
          stepCampaign({ ...ctx, actor: { type, id: "x" } }, "c1", step)
        ).rejects.toMatchObject({ code: "forbidden", status: 403 })
      }
      expect(svc.applyCampaign).not.toHaveBeenCalled()
    }
  })

  it("review fails when a creative is no longer approved", async () => {
    const { svc, ctx } = setup({
      campaign: { status: "awaiting_review", creative_ids: ["cr1", "cr2"] },
    })
    svc.creativesOfPlan.mockResolvedValue([
      { id: "cr1", status: "approved" },
      { id: "cr2", status: "rejected" },
    ])
    await expect(stepCampaign(ctx, "c1", "review")).rejects.toMatchObject({
      code: "creative_not_approved",
    })
    svc.creativesOfPlan.mockResolvedValue([{ id: "cr1", status: "approved" }])
    await expect(stepCampaign(ctx, "c1", "review")).rejects.toMatchObject({
      code: "creative_not_approved",
    })
  })

  it("will not schedule a campaign whose window has ended", async () => {
    const { ctx } = setup({
      campaign: { status: "approved", end_day: "2026-03-09" },
    })
    await expect(stepCampaign(ctx, "c1", "schedule")).rejects.toMatchObject({
      code: "campaign_window_passed",
    })
  })

  it("cancelling a live campaign pauses it at the provider first; cancelling a draft does not", async () => {
    const live = setup({
      campaign: { status: "active", external_campaign_ref: "ext1" },
    })
    expect((await stepCampaign(live.ctx, "c1", "cancel")).status).toBe(
      "cancelled"
    )
    expect(live.a.pause).toHaveBeenCalledTimes(1)
    const draft = setup({ campaign: { status: "draft" } })
    await stepCampaign(draft.ctx, "c1", "cancel")
    expect(draft.a.pause).not.toHaveBeenCalled()
    // If the provider pause fails the campaign stays active (spend is not assumed stopped).
    const bad = setup({
      campaign: { status: "active", external_campaign_ref: "ext1" },
      adapter: adapter({
        pause: jest.fn(async () => {
          throw new Error("down")
        }),
      }),
    })
    await expect(stepCampaign(bad.ctx, "c1", "cancel")).rejects.toThrow("down")
    expect(bad.svc.state.c.status).toBe("active")
    // A terminal campaign cannot be cancelled.
    const done = setup({ campaign: { status: "completed" } })
    await expect(stepCampaign(done.ctx, "c1", "cancel")).rejects.toMatchObject({
      code: "invalid_transition",
    })
  })
})

describe("plans, creatives and experiments", () => {
  const facts = (over: Record<string, unknown> = {}) => ({
    run_id: "run1",
    link_id: "l1",
    product_id: "prod1",
    store_id: "s1",
    effective_status: "passed",
    finished_at: "2026-03-01T00:00:00.000Z",
    margin_pairs: [
      {
        variant_id: "v1",
        market: "nl",
        status: "passed",
        calculation: {
          net_price: "10000",
          contribution: "4000",
          margin_bp: "4000",
        },
      },
    ],
    ...over,
  })
  const planInput = {
    link_id: "l1",
    market: "nl" as const,
    objective: "sales" as const,
    channels: ["meta_ads"] as never,
    idempotency_key: "idem1",
  }

  it("createPlanFlow refuses a missing, foreign or failing validation with the reasons", async () => {
    for (const [f, reason] of [
      [null, "validation_missing"],
      [facts({ store_id: "other" }), "validation_other_store"],
      [facts({ effective_status: "expired" }), "validation_expired"],
      [facts({ effective_status: "failed" }), "validation_not_passed"],
    ] as const) {
      const { svc, ctx } = setup({
        extra: {
          [MARKETING_VALIDATION_FACTS_KEY]: { read: async () => f },
        },
      })
      svc.createPlan = jest.fn()
      await expect(createPlanFlow(ctx, planInput)).rejects.toMatchObject({
        code: "plan_not_eligible",
        status: 409,
        message: expect.stringContaining(reason),
      })
      expect(svc.createPlan).not.toHaveBeenCalled()
    }
  })

  it("createPlanFlow persists the worst-case economics from the validation run", async () => {
    const { svc, ctx } = setup({
      extra: {
        [MARKETING_VALIDATION_FACTS_KEY]: { read: async () => facts() },
      },
    })
    svc.createPlan = jest.fn(async () => ({ plan: {}, created: true }))
    await createPlanFlow(ctx, { ...planInput, target_cac_minor: 100 })
    const [store, data, actor] = svc.createPlan.mock.calls[0]
    expect(store).toBe("s1")
    expect(actor).toBe(ADMIN)
    expect(data).toMatchObject({
      product_id: "prod1",
      variant_id: "v1",
      validation_run_id: "run1",
      idempotency_key: "idem1",
      economics: { break_even_cac_minor: 4000, label: "estimated" },
    })
    // A target above break-even is refused.
    await expect(
      createPlanFlow(ctx, { ...planInput, target_cac_minor: 99999 })
    ).rejects.toMatchObject({
      message: expect.stringContaining("target_cac_above_break_even"),
    })
  })

  it("createCreativeFlow checks claims against the product's facts and stores the verdict", async () => {
    const { svc, ctx } = setup({
      extra: {
        [MARKETING_PRODUCT_FACTS_KEY]: {
          read: async () => ({ material: "ceramic" }),
        },
      },
    })
    svc.createCreative = jest.fn(async (_s: string, d: any) => d)
    const out = await createCreativeFlow(ctx, {
      plan_id: "p1",
      channel: "meta_ads",
      locale: "nl-NL",
      headline: "Mok",
      body: "Mooie mok",
      claims: [
        { key: "material", value: "glass" },
        { key: "weight_g", value: 5 },
      ],
      origin: "ai_suggested",
    })
    const findings = (out.check as any).findings.map((f: any) => f.code)
    expect(findings).toEqual(
      expect.arrayContaining(["claim_mismatch", "claim_unknown_fact"])
    )
    expect(out.source_facts).toEqual({ material: "ceramic" })
    expect(out.facts_hash).toEqual(expect.any(String))
    // Unknown product: no facts, so every claim is unsupported.
    const none = setup({
      extra: { [MARKETING_PRODUCT_FACTS_KEY]: { read: async () => null } },
    })
    none.svc.createCreative = jest.fn(async (_s: string, d: any) => d)
    const o2 = await createCreativeFlow(none.ctx, {
      plan_id: "p1",
      channel: "meta_ads",
      locale: "nl-NL",
      headline: "h",
      body: "b",
      claims: [{ key: "material", value: "ceramic" }],
      origin: "human",
    })
    expect(o2.source_facts).toEqual({})
    expect((o2.check as any).findings[0].code).toBe("claim_unknown_fact")
  })

  it("experimentFlow needs every arm to be an approved creative of the plan", async () => {
    const { svc, ctx } = setup({})
    svc.addProposal = jest.fn(async () => ({}))
    svc.creativesOfPlan.mockResolvedValue([
      { id: "a", status: "approved" },
      { id: "b", status: "draft" },
    ])
    const input = {
      hypothesis_code: "h1",
      metric: "cac" as never,
      arms: [
        { creative_id: "a", split_bp: 5000 },
        { creative_id: "b", split_bp: 5000 },
      ],
      max_days: 14,
    }
    await expect(experimentFlow(ctx, "p1", input)).rejects.toMatchObject({
      code: "creative_not_approved",
    })
    expect(svc.addProposal).not.toHaveBeenCalled()
    // An invalid design (splits not summing to 100 %) is a 400, not a crash.
    svc.creativesOfPlan.mockResolvedValue([
      { id: "a", status: "approved" },
      { id: "b", status: "approved" },
    ])
    await expect(
      experimentFlow(ctx, "p1", {
        ...input,
        arms: [
          { creative_id: "a", split_bp: 1000 },
          { creative_id: "b", split_bp: 1000 },
        ],
      })
    ).rejects.toMatchObject({ code: "invalid_experiment", status: 400 })
  })
})

describe("e-mail audience", () => {
  it("only an e-mail campaign before activation has an audience", async () => {
    const ads = setup({ campaign: { status: "draft" } })
    await expect(setAudienceFlow(ads.ctx, "c1", ["k"])).rejects.toMatchObject({
      code: "not_email",
    })
    const active = setup({ campaign: { channel: "email", status: "active" } })
    await expect(
      setAudienceFlow(active.ctx, "c1", ["k"])
    ).rejects.toMatchObject({ code: "invalid_transition" })
  })

  it("stores eligible and excluded counts from consent and suppression", async () => {
    const { svc, ctx } = setup({
      campaign: { channel: "email", status: "draft" },
    })
    svc.consentStatuses.mockResolvedValue(
      new Map([
        ["k1", "confirmed"],
        ["k2", "confirmed"],
        ["k3", "pending"],
      ])
    )
    svc.suppressedKeys.mockResolvedValue(new Set(["k2"]))
    const out = await setAudienceFlow(ctx, "c1", ["k1", "k2", "k3", "k4"])
    expect(out.audience).toMatchObject({
      requested: 4,
      eligible_count: 1,
      eligible: ["k1"],
      checked_at: NOW.toISOString(),
    })
  })
})

describe("consent flows", () => {
  it("signup sends the token only in the mock mail, never to the caller", async () => {
    const { svc, outbox, ctx } = setup({})
    svc.consentStep = jest.fn(async () => ({
      written: true,
      status: "pending",
    }))
    const out = await signupFlow(ctx, {
      address: "A@Example.com",
      source: "signup_form",
      evidence_ref: "ev1",
    })
    expect(out).toEqual({
      subject_key: expect.any(String),
      status: "pending",
      simulated: true,
    })
    expect(JSON.stringify(out)).not.toContain(
      outbox.sent[0].confirmation_token!
    )
    expect(outbox.sent).toHaveLength(1)
    expect(outbox.sent[0]).toMatchObject({
      template: "double_opt_in",
      subject_key: out.subject_key,
    })
    // The store keeps only a hash of the token, never the address or the token.
    const step = svc.consentStep.mock.calls[0][3]
    expect(step.kind).toBe("request")
    expect(step.token_hash).not.toBe(outbox.sent[0].confirmation_token)
    expect(JSON.stringify(svc.consentStep.mock.calls[0])).not.toMatch(
      /example\.com/i
    )
    // Same address, same store: same key (case-insensitive); case does not matter.
    const again = await signupFlow(ctx, {
      address: "a@example.com",
      source: "signup_form",
      evidence_ref: "ev2",
    })
    expect(again.subject_key).toBe(out.subject_key)
  })

  it("signup sends no second mail when the request was not newly written", async () => {
    const { svc, outbox, ctx } = setup({})
    svc.consentStep = jest.fn(async () => ({
      written: false,
      status: "pending",
    }))
    await signupFlow(ctx, {
      address: "a@example.com",
      source: "signup_form",
      evidence_ref: "e",
    })
    expect(outbox.sent).toEqual([])
  })

  it("signup rejects order and unknown sources as consent, and any source but the form", async () => {
    const { svc, ctx } = setup({})
    svc.consentStep = jest.fn()
    for (const source of ["order", "checkout", "made_up", "admin_import"]) {
      await expect(
        signupFlow(ctx, {
          address: "a@example.com",
          source,
          evidence_ref: "e",
        })
      ).rejects.toMatchObject({ status: 400 })
    }
    expect(svc.consentStep).not.toHaveBeenCalled()
  })

  it("subject keys are store-scoped and hash-key problems fail closed (503)", async () => {
    const a = setup({})
    const b = setup({})
    b.ctx.store_id = "s2"
    for (const s of [a, b])
      s.svc.consentStep = jest.fn(async () => ({ written: true, status: "p" }))
    const body = {
      address: "a@example.com",
      source: "signup_form",
      evidence_ref: "e",
    }
    const ka = (await signupFlow(a.ctx, body)).subject_key
    const kb = (await signupFlow(b.ctx, body)).subject_key
    expect(ka).not.toBe(kb)

    const prev = process.env.MARKETING_CONSENT_HASH_KEY
    process.env.MARKETING_CONSENT_HASH_KEY = "too-short"
    try {
      await expect(signupFlow(a.ctx, body)).rejects.toMatchObject({
        code: "hash_key_missing",
        status: 503,
      })
      await expect(
        unsubscribeFlow(a.ctx, {
          address: "a@example.com",
          source: "unsubscribe_link",
        })
      ).rejects.toMatchObject({ status: 503 })
    } finally {
      if (prev === undefined) delete process.env.MARKETING_CONSENT_HASH_KEY
      else process.env.MARKETING_CONSENT_HASH_KEY = prev
    }
  })

  it("unsubscribe and suppress accept a key or an address, and reject neither", async () => {
    const { svc, ctx } = setup({})
    svc.unsubscribe = jest.fn(async () => ({ status: "withdrawn" }))
    svc.suppress = jest.fn(async () => ({ status: "suppressed" }))
    const byKey = await unsubscribeFlow(ctx, {
      subject_key: "key",
      source: "unsubscribe_link",
    })
    expect(byKey).toEqual({ subject_key: "key", status: "withdrawn" })
    const byAddr = await unsubscribeFlow(ctx, {
      address: "a@example.com",
      source: "admin_withdrawal",
    })
    expect(byAddr.subject_key).toEqual(expect.any(String))
    expect(byAddr.subject_key).not.toContain("example")
    const sup = await suppressFlow(ctx, {
      address: "a@example.com",
      reason: "complaint" as never,
    })
    expect(sup.subject_key).toBe(byAddr.subject_key)
    await expect(
      suppressFlow(ctx, { reason: "complaint" as never })
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      unsubscribeFlow(ctx, { source: "unsubscribe_link" })
    ).rejects.toMatchObject({ status: 400 })
  })
})

describe("provider claims, attribution and recommendations", () => {
  it("records a provider claim with the adapter kind and refuses a missing adapter", async () => {
    const { svc, ctx } = setup({})
    svc.recordOrderClaim = jest.fn(async (_s: string, c: any) => c)
    const out = await recordClaimFlow(ctx, "c1", {
      order_id: "o1",
      value_minor: 500,
    })
    expect(out).toMatchObject({
      campaign_id: "c1",
      channel: "meta_ads",
      order_id: "o1",
      value_minor: 500,
      kind: "mock",
      observed_at: NOW,
    })
    const none = setup({ adapter: null })
    none.svc.recordOrderClaim = jest.fn()
    await expect(
      recordClaimFlow(none.ctx, "c1", { order_id: "o", value_minor: 1 })
    ).rejects.toMatchObject({ code: "adapter_unavailable" })
    expect(none.svc.recordOrderClaim).not.toHaveBeenCalled()
  })

  it("spendOf excludes released versions and is only complete when every version is confirmed", () => {
    const v = (state: string, confirmed: number | null) => ({
      state,
      confirmed_minor: confirmed,
    })
    expect(
      spendOf(
        campaign({
          budget_versions: [v("confirmed", 100), v("released", null)],
        })
      )
    ).toMatchObject({ amount_minor: 100, complete: true, kind: "mock" })
    expect(
      spendOf(
        campaign({
          budget_versions: [v("confirmed", 100), v("committed", null)],
        })
      )
    ).toMatchObject({ amount_minor: 100, complete: false })
    // No versions is never "complete": zero spend is unknown, not confirmed.
    expect(spendOf(campaign({ budget_versions: [] }))).toMatchObject({
      amount_minor: 0,
      complete: false,
    })
  })

  describe("spendOf confirmed amounts", () => {
    const confirmed = (confirmed_minor: number | null) => ({
      state: "confirmed",
      confirmed_minor,
    })
    const spend = (
      ...budget_versions: { state: string; confirmed_minor?: number | null }[]
    ) => spendOf(campaign({ budget_versions }))

    it.each([confirmed(null), { state: "confirmed" }])(
      "keeps partial spend pending for an unknown amount: %j",
      (unknown) => {
        expect(
          spend(confirmed(125), unknown, {
            state: "released",
            confirmed_minor: 50,
          })
        ).toMatchObject({ amount_minor: 125, complete: false })
      }
    )

    it("accepts explicit zero and the exact safe total", () => {
      expect(spend(confirmed(0))).toMatchObject({
        amount_minor: 0,
        complete: true,
      })
      const max = Number.MAX_SAFE_INTEGER
      expect(
        spend(confirmed(max - 1), confirmed(1), {
          state: "released",
          confirmed_minor: 1,
        })
      ).toMatchObject({ amount_minor: max, complete: true })
    })

    it("rejects a total one minor unit above the safe limit", () => {
      expect(() =>
        spend(confirmed(Number.MAX_SAFE_INTEGER), confirmed(1))
      ).toThrow("invalid_money")
    })
  })

  it("recommendations are stored only on request and never claim causality", async () => {
    const { svc, ctx } = setup({
      extra: {
        acMarketingOrderFacts: { read: async () => new Map() },
      },
    })
    const c = campaign({
      budget_versions: [
        {
          state: "confirmed",
          confirmed_minor: 1000,
          from: "2026-03-01",
          to: "2026-03-02",
        },
      ],
    })
    svc.findCampaigns.mockResolvedValue({ campaigns: [c] })
    svc.providerConversions = jest.fn(async () => [])
    svc.addProposal = jest.fn(async () => ({}))
    const dry = await recommendationsFlow(ctx, "p1", false)
    expect(dry.causal).toBe(false)
    expect(dry.recommendations).toHaveLength(1)
    expect(svc.addProposal).not.toHaveBeenCalled()
    await recommendationsFlow(ctx, "p1", true)
    expect(svc.addProposal).toHaveBeenCalledTimes(1)
    expect(svc.addProposal.mock.calls[0][1]).toMatchObject({
      type: "recommendation",
      campaign_id: "c1",
    })
  })
})

// ----- reconciliation -------------------------------------------------------------------

const uncertainCampaign = (over: Record<string, unknown> = {}) => ({
  status: "reconciliation_required",
  attempts: [{ attempt: 1, idempotency_key: "key1", result: "uncertain" }],
  budget_versions: [
    {
      n: 1,
      governance_key: "g1",
      from: "2026-03-10",
      to: "2026-03-12",
      daily_minor: 1000,
      currency: "eur",
      reserved_minor: 3000,
      state: "uncertain",
      confirmed_minor: null,
      closed_on: null,
    },
  ],
  ...over,
})

describe("reconcileFlow", () => {
  it("refuses a campaign that does not need reconciliation", async () => {
    const { a, ctx } = setup({ campaign: { status: "active" } })
    await expect(reconcileFlow(ctx, "c1")).rejects.toMatchObject({
      code: "invalid_transition",
    })
    expect(a.findCampaign).toBeUndefined()
  })

  it("a provider that has the campaign makes it active with its ref and accepted attempt", async () => {
    const a = adapter({
      findCampaign: jest.fn(async () => ({
        external_campaign_ref: "ext9",
      })),
    } as never)
    const { svc, ctx } = setup({ campaign: uncertainCampaign(), adapter: a })
    const out = await reconcileFlow(ctx, "c1")
    expect(a.findCampaign).toHaveBeenCalledWith({ idempotency_key: "key1" })
    expect(out.status).toBe("active")
    expect(out.external_campaign_ref).toBe("ext9")
    expect(out.attempts[0].result).toBe("accepted")
    // The budget version stays uncertain until an admin settles it in governance.
    expect(out.budget_versions[0].state).toBe("uncertain")
    expect(svc.state.events.at(-1).type).toBe("reconcile.auto")
  })

  it("not found with guaranteed key lookup fails the campaign and cuts the uncertain version", async () => {
    const a = adapter({ findCampaign: jest.fn(async () => null) } as never)
    const { ctx } = setup({ campaign: uncertainCampaign(), adapter: a })
    const out = await reconcileFlow(ctx, "c1")
    expect(out.status).toBe("failed")
    expect(out.attempts[0].result).toBe("not_sent")
    expect(out.budget_versions[0].to < out.budget_versions[0].from).toBe(true)
    expect(out.external_campaign_ref).toBeNull()
  })

  it("a failed lookup, or a lookup that is not guaranteed, never concludes: it stays undecided", async () => {
    const boom = adapter({
      findCampaign: jest.fn(async () => {
        throw new Error("timeout")
      }),
    } as never)
    const s1 = setup({ campaign: uncertainCampaign(), adapter: boom })
    const o1 = await reconcileFlow(s1.ctx, "c1")
    expect(o1.status).toBe("reconciliation_required")
    expect(o1.attempts[0].result).toBe("uncertain")
    expect(o1.last_reconcile).toMatchObject({ reason: "lookup_failed" })
    expect(s1.svc.state.events.at(-1).type).toBe("reconcile.undecided")

    const notFound = adapter({
      findCampaign: jest.fn(async () => null),
    } as never)
    const s2 = setup({ campaign: uncertainCampaign(), adapter: notFound })
    s2.ctx.container = {
      resolve: (k: string) =>
        k === MARKETING_ADAPTERS_KEY
          ? { get: () => notFound, keyLookupGuaranteed: () => false }
          : (s2.ctx.container as any).__resolve(k),
    } as never
    ;(s2.ctx.container as any).__resolve = (k: string) =>
      k === MARKETING_OPS_MODULE ? s2.svc : undefined
    const o2 = await reconcileFlow(s2.ctx, "c1")
    expect(o2.status).toBe("reconciliation_required")
    expect(o2.last_reconcile).toMatchObject({ reason: "lookup_unsupported" })
  })
})

describe("adminReconcileFlow", () => {
  const undecided = uncertainCampaign({
    last_reconcile: {
      state: "reconciliation_required",
      reason: "lookup_failed",
    },
  })

  it("is only allowed after an undecided automatic reconciliation", async () => {
    for (const campaign of [
      uncertainCampaign(), // never tried
      uncertainCampaign({
        last_reconcile: { state: "active", external_campaign_ref: "x" },
      }),
      { status: "active" },
    ]) {
      const { svc, ctx } = setup({ campaign })
      await expect(
        adminReconcileFlow(ctx, "c1", { state: "failed", evidence_ref: "tkt" })
      ).rejects.toMatchObject({
        code: "reconciliation_not_undecided",
        status: 409,
      })
      expect(svc.applyCampaign).not.toHaveBeenCalled()
    }
  })

  it("needs an admin, evidence and, to mark active, a provider reference", async () => {
    const sys = setup({ campaign: undecided })
    sys.ctx.actor = { type: "system", id: "job" }
    await expect(
      adminReconcileFlow(sys.ctx, "c1", { state: "failed", evidence_ref: "t" })
    ).rejects.toMatchObject({ code: "admin_required", status: 403 })
    const noEv = setup({ campaign: undecided })
    await expect(
      adminReconcileFlow(noEv.ctx, "c1", {
        state: "failed",
        evidence_ref: "  ",
      })
    ).rejects.toMatchObject({ code: "evidence_required", status: 400 })
    const noRef = setup({ campaign: undecided })
    await expect(
      adminReconcileFlow(noRef.ctx, "c1", {
        state: "active",
        evidence_ref: "t",
      })
    ).rejects.toMatchObject({ code: "external_ref_required", status: 400 })
    for (const s of [sys, noEv, noRef])
      expect(s.svc.applyCampaign).not.toHaveBeenCalled()
  })

  it("records the admin decision with its evidence", async () => {
    const act = setup({ campaign: undecided })
    const a = await adminReconcileFlow(act.ctx, "c1", {
      state: "active",
      evidence_ref: " console-export-1 ",
      external_campaign_ref: " ext7 ",
    })
    expect(a.status).toBe("active")
    expect(a.external_campaign_ref).toBe("ext7")
    expect(act.svc.state.events.at(-1)).toMatchObject({
      type: "reconcile.admin",
      data: { state: "active", evidence_ref: "console-export-1" },
    })
    const fail = setup({ campaign: undecided })
    const f = await adminReconcileFlow(fail.ctx, "c1", {
      state: "failed",
      evidence_ref: "t",
    })
    expect(f.status).toBe("failed")
    expect(f.attempts[0].result).toBe("not_sent")
  })
})

// ----- sync ----------------------------------------------------------------------------------

const version = (over: Record<string, unknown> = {}) => ({
  n: 1,
  governance_key: "g1",
  from: "2026-03-08",
  to: "2026-03-12",
  daily_minor: 1000,
  currency: "eur",
  reserved_minor: 5000,
  state: "committed",
  confirmed_minor: null,
  closed_on: null,
  ...over,
})
const snap = (status: string, daily = 1000) => ({
  external_campaign_ref: "ext1",
  idempotency_key: "key1",
  status,
  budget: { daily_minor: daily, currency: "eur" },
  observed_at: NOW.toISOString(),
  kind: "mock",
})
function syncAdapter(
  over: Record<string, unknown> = {},
  caps: Record<string, boolean> = {}
) {
  return adapter({
    capabilities: { get_spend: false, get_conversions: false, ...caps },
    getStatus: jest.fn(async () => snap("active")),
    getSpend: jest.fn(async () => ({
      days: [],
      complete: true,
      currency: "eur",
    })),
    getConversions: jest.fn(async () => ({
      conversions: 2,
      value_minor: 500,
      currency: "eur",
      kind: "mock",
    })),
    ...over,
  } as never)
}
const live = (over: Record<string, unknown> = {}) => ({
  status: "active",
  external_campaign_ref: "ext1",
  start_day: "2026-03-08",
  end_day: "2026-03-12",
  budget_versions: [version()],
  ...over,
})

describe("syncCampaignFlow", () => {
  it("does nothing for a campaign that cannot spend or has no provider reference", async () => {
    for (const campaign of [
      { status: "scheduled", external_campaign_ref: "ext1" },
      { status: "active", external_campaign_ref: null },
    ]) {
      const a = syncAdapter()
      const { svc, ctx } = setup({ campaign, adapter: a })
      const r = await syncCampaignFlow(ctx, "c1")
      expect(r).toMatchObject({ findings: [], exceptions: 0 })
      expect(a.getStatus).not.toHaveBeenCalled()
      expect(svc.applyCampaign).not.toHaveBeenCalled()
    }
  })

  it("provider running while we are paused: pauses it again, keeps it paused and opens one exception", async () => {
    const open = jest.fn(async (_e: unknown) => ({ created: true }))
    const a = syncAdapter({ getStatus: jest.fn(async () => snap("active")) })
    const { svc, ctx } = setup({
      campaign: live({ status: "paused" }),
      adapter: a,
      exceptions: { open },
    })
    const r = await syncCampaignFlow(ctx, "c1")
    expect(r.findings).toEqual(["provider_running_while_paused"])
    expect(a.pause).toHaveBeenCalledTimes(1)
    expect(r.exceptions).toBe(1)
    expect(r.status).toBe("paused")
    expect(open.mock.calls[0][0]).toMatchObject({
      kind: "budget_overrun",
      severity: "critical",
      reason_code: "provider_running_while_paused",
    })
    expect(svc.state.events.map((e: any) => e.type)).toContain("drift.status")
  })

  it("a provider rejection by policy pauses an active campaign and opens a reconciliation exception", async () => {
    const open = jest.fn(async (_e: unknown) => ({ created: true }))
    const a = syncAdapter({ getStatus: jest.fn(async () => snap("rejected")) })
    const { svc, ctx } = setup({
      campaign: live(),
      adapter: a,
      exceptions: { open },
    })
    const r = await syncCampaignFlow(ctx, "c1")
    expect(r.findings).toContain("provider_rejected_by_policy")
    expect(svc.state.c.status).toBe("paused")
    expect(open.mock.calls[0][0]).toMatchObject({
      kind: "reconciliation_discrepancy",
    })
    // The pause call is skipped: the provider is not running.
    expect(a.pause).not.toHaveBeenCalled()
  })

  it("an exception that already exists is not counted twice, and a missing exception port does not break the sync", async () => {
    const dup = setup({
      campaign: live({ status: "paused" }),
      adapter: syncAdapter(),
      exceptions: { open: jest.fn(async () => ({ created: false })) },
    })
    expect((await syncCampaignFlow(dup.ctx, "c1")).exceptions).toBe(0)
    const none = setup({
      campaign: live({ status: "paused" }),
      adapter: syncAdapter(),
    })
    expect((await syncCampaignFlow(none.ctx, "c1")).exceptions).toBe(0)
  })

  it("a failed provider pause still pauses locally and raises the exception", async () => {
    const open = jest.fn(async (_e: unknown) => ({ created: true }))
    const a = syncAdapter({
      pause: jest.fn(async () => {
        throw new Error("down")
      }),
    })
    const { svc, ctx } = setup({
      campaign: live({ status: "cancelled" }),
      adapter: a,
      exceptions: { open },
    })
    const r = await syncCampaignFlow(ctx, "c1")
    expect(r.findings).toEqual(["provider_running_while_closed"])
    expect(r.exceptions).toBe(1)
    expect(svc.state.c.status).toBe("cancelled")
  })

  it("follows a benign provider pause or end instead of treating it as critical", async () => {
    for (const [provider, expected] of [
      ["paused", "paused"],
      ["ended", "completed"],
    ] as const) {
      const a = syncAdapter({ getStatus: jest.fn(async () => snap(provider)) })
      const open = jest.fn()
      const { svc, ctx } = setup({
        campaign: live(),
        adapter: a,
        exceptions: { open },
      })
      const r = await syncCampaignFlow(ctx, "c1")
      expect(r.status).toBe(expected)
      expect(open).not.toHaveBeenCalled()
      expect(svc.state.events.map((e: any) => e.type)).toContain(
        "drift.followed"
      )
    }
  })

  it("a status lookup failure is recorded and the sync carries on", async () => {
    const a = syncAdapter({
      getStatus: jest.fn(async () => {
        throw new Error("rate limited")
      }),
    })
    const { svc, ctx } = setup({ campaign: live(), adapter: a })
    const r = await syncCampaignFlow(ctx, "c1")
    expect(r.findings).toEqual([])
    expect(svc.state.events.map((e: any) => e.type)).toContain(
      "sync.status_failed"
    )
  })

  it("spend above the allowed daily budget pauses the campaign and opens a budget_overrun", async () => {
    const open = jest.fn(async (_e: unknown) => ({ created: true }))
    const a = syncAdapter(
      {
        getSpend: jest.fn(async () => ({
          days: [
            {
              day: "2026-03-09",
              amount_minor: 9000,
              currency: "eur",
              label: "actual",
            },
          ],
          complete: true,
          currency: "eur",
        })),
      },
      { get_spend: true }
    )
    const { svc, ctx } = setup({
      campaign: live(),
      adapter: a,
      exceptions: { open },
    })
    const r = await syncCampaignFlow(ctx, "c1")
    expect(r.findings.length).toBeGreaterThan(0)
    expect(svc.state.c.status).toBe("paused")
    expect(a.pause).toHaveBeenCalled()
    expect(open.mock.calls[0][0]).toMatchObject({ kind: "budget_overrun" })
    // The overrun is never settled as a success: the version is not confirmed here.
    expect(r.confirmed_versions).toEqual([])
  })

  it("a failed spend lookup is recorded, not mistaken for zero spend", async () => {
    const a = syncAdapter(
      {
        getSpend: jest.fn(async () => {
          throw new Error("no data")
        }),
      },
      { get_spend: true }
    )
    const { gov, svc, ctx } = setup({
      campaign: live({ end_day: "2026-03-09", status: "completed" }),
      adapter: a,
    })
    const r = await syncCampaignFlow(ctx, "c1")
    expect(svc.state.events.map((e: any) => e.type)).toContain(
      "sync.spend_failed"
    )
    // Not final: nothing is confirmed in governance without the spend report.
    expect(r.confirmed_versions).toEqual([])
    expect(gov.confirm).not.toHaveBeenCalled()
  })

  it("completes an active campaign after its end day and stops the provider", async () => {
    const a = syncAdapter()
    const { svc, ctx } = setup({
      campaign: live({
        end_day: "2026-03-09",
        budget_versions: [version({ to: "2026-03-09" })],
      }),
      adapter: a,
    })
    const r = await syncCampaignFlow(ctx, "c1")
    expect(r.status).toBe("completed")
    expect(a.pause).toHaveBeenCalledTimes(1)
    expect(svc.state.events.map((e: any) => e.type)).toContain(
      "campaign.completed"
    )
    // Completion is recorded even when the provider pause fails.
    const bad = syncAdapter({
      pause: jest.fn(async () => {
        throw new Error("x")
      }),
    })
    const s2 = setup({
      campaign: live({ end_day: "2026-03-09", budget_versions: [] }),
      adapter: bad,
    })
    expect((await syncCampaignFlow(s2.ctx, "c1")).status).toBe("completed")
  })

  it("settles a finished version with the provider's final spend and confirms it in governance", async () => {
    const a = syncAdapter(
      {
        getSpend: jest.fn(async () => ({
          days: [
            {
              day: "2026-03-08",
              amount_minor: 900,
              currency: "eur",
              label: "actual",
            },
            {
              day: "2026-03-09",
              amount_minor: 800,
              currency: "eur",
              label: "actual",
            },
          ],
          complete: true,
          currency: "eur",
        })),
      },
      { get_spend: true }
    )
    const { gov, svc, ctx } = setup({
      campaign: live({
        status: "completed",
        end_day: "2026-03-09",
        budget_versions: [version({ to: "2026-03-09", reserved_minor: 2000 })],
      }),
      adapter: a,
    })
    const r = await syncCampaignFlow(ctx, "c1")
    expect(r.confirmed_versions).toEqual([1])
    expect(gov.confirm).toHaveBeenCalledWith(
      { idempotency_key: "g1" },
      { status: "succeeded", amount_minor: 1700 }
    )
    expect(svc.state.c.budget_versions[0]).toMatchObject({
      state: "confirmed",
      confirmed_minor: 1700,
    })
    expect(svc.state.events.at(-1).type).toBe("spend.confirmed")
  })

  it("spend above the reservation is confirmed but raises an overrun exception; an incomplete report waits", async () => {
    const open = jest.fn(async (_e: unknown) => ({ created: true }))
    const days = [
      {
        day: "2026-03-08",
        amount_minor: 900,
        currency: "eur",
        label: "actual",
      },
      {
        day: "2026-03-09",
        amount_minor: 900,
        currency: "eur",
        label: "actual",
      },
    ]
    const over = syncAdapter(
      {
        getSpend: jest.fn(async () => ({
          days,
          complete: true,
          currency: "eur",
        })),
      },
      { get_spend: true }
    )
    const camp = live({
      status: "completed",
      end_day: "2026-03-09",
      budget_versions: [version({ to: "2026-03-09", reserved_minor: 1000 })],
    })
    const a = setup({ campaign: camp, adapter: over, exceptions: { open } })
    const r = await syncCampaignFlow(a.ctx, "c1")
    expect(r.confirmed_versions).toEqual([1])
    expect(open.mock.calls.map((c) => (c[0] as any).reason_code)).toContain(
      "version_1_over_reservation"
    )
    const pending = syncAdapter(
      {
        getSpend: jest.fn(async () => ({
          days,
          complete: false,
          currency: "eur",
        })),
      },
      { get_spend: true }
    )
    const b = setup({ campaign: camp, adapter: pending })
    expect((await syncCampaignFlow(b.ctx, "c1")).confirmed_versions).toEqual([])
    expect(b.gov.confirm).not.toHaveBeenCalled()
  })

  it("an e-mail version (no media spend) is confirmed at zero only once its range is over", async () => {
    const run = async (to: string) => {
      const s = setup({
        campaign: live({
          channel: "email",
          status: "completed",
          end_day: to,
          budget_versions: [version({ to, reserved_minor: 0 })],
        }),
        adapter: syncAdapter(),
      })
      return { r: await syncCampaignFlow(s.ctx, "c1"), gov: s.gov }
    }
    const done = await run("2026-03-09")
    expect(done.r.confirmed_versions).toEqual([1])
    expect(done.gov.confirm).toHaveBeenCalledWith(expect.anything(), {
      status: "succeeded",
      amount_minor: 0,
    })
    const open = await run("2026-03-12")
    expect(open.r.confirmed_versions).toEqual([])
  })

  it("records provider conversions for final days only, skips known days and stops at the first provider error", async () => {
    const getConversions = jest
      .fn()
      .mockResolvedValueOnce({
        conversions: 2,
        value_minor: 500,
        currency: "eur",
        kind: "mock",
      })
      .mockRejectedValueOnce(new Error("quota"))
    const a = syncAdapter({ getConversions }, { get_conversions: true })
    const { svc, ctx } = setup({
      campaign: live({
        start_day: "2026-03-05",
        end_day: "2026-03-12",
        budget_versions: [],
      }),
      adapter: a,
    })
    svc.providerConversions = jest.fn(async () => [
      { record_type: "aggregate", period_from: "2026-03-05" },
      { record_type: "order_claim", period_from: "2026-03-06" },
    ])
    svc.recordProviderAggregate = jest.fn(async () => ({ created: true }))
    const r = await syncCampaignFlow(ctx, "c1")
    // Final days are up to two days before today: 05..08. Day 05 is known.
    expect(getConversions.mock.calls.map((c) => c[1].from)).toEqual([
      "2026-03-06",
      "2026-03-07",
    ])
    expect(r.conversion_days).toBe(1)
    expect(svc.recordProviderAggregate.mock.calls[0][1]).toMatchObject({
      period_from: "2026-03-06",
      conversions: 2,
      idempotency_key: "agg:c1:2026-03-06",
    })
  })
})
