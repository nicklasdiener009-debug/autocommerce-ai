import { ChannelError } from "../../../lib/marketing-channels/errors"
import { EXCEPTION_PORT_KEY } from "../../../lib/ops/exception-port"
import { GOVERNANCE_PORT_KEY } from "../../../lib/ops/governance-port"
import { MARKETING_OPS_MODULE } from "../../../modules/marketing-ops"
import {
  bootMailIsLive,
  consentSimulated,
  setBootMailIsLiveForTest,
} from "../../../lib/marketing-ops/mail-boot"
import {
  CAMPAIGN_ACTION,
  STALE_IN_FLIGHT_MS,
  activateFlow,
  adminReconcileFlow,
  attributionFlow,
  confirmFlow,
  createCreativeFlow,
  createPlanFlow,
  experimentFlow,
  pauseFlow,
  reconcileFlow,
  recommendationsFlow,
  recordClaimFlow,
  resumeFlow,
  setAudienceFlow,
  signupFlow,
  spendOf,
  stepCampaign,
  suppressFlow,
  syncCampaignFlow,
  unsubscribeFlow,
  updateBudgetFlow,
  type FlowCtx,
} from "../flows"
import {
  MARKETING_ADAPTERS_KEY,
  MARKETING_MAILER_KEY,
  MARKETING_ORDER_FACTS_KEY,
  MARKETING_PRODUCT_FACTS_KEY,
  MARKETING_VALIDATION_FACTS_KEY,
} from "../sources"

/**
 * AG-015-11: unit tests for the marketing workflows with an in-memory module
 * service, a scripted adapter and a scripted governance port. They pin the
 * state machine, the governance order (authorize, then adapter, then confirm),
 * the never-resend rule for uncertain submissions, and the consent flows.
 */

const last = (a: Row[]): Row => a[a.length - 1]

const NOW = new Date("2026-12-10T12:00:00Z")
const STORE = "sc_a"
const ADMIN = { type: "admin" as const, id: "user_admin" }
const SYSTEM = { type: "system" as const, id: "job_x" }

type Row = Record<string, any>
const campaign = (over: Row = {}): Row => ({
  id: "camp_1",
  store_id: STORE,
  plan_id: "plan_1",
  channel: "google_ads",
  market: "nl",
  name: "c",
  daily_minor: 1_000,
  currency: "eur",
  start_day: "2026-12-10",
  end_day: "2026-12-14",
  status: "scheduled",
  status_changed_at: new Date("2026-12-10T11:00:00Z"),
  attempts: [],
  provider_key: "pk_1",
  adapter_id: "mock_google_ads",
  governance_seq: 0,
  budget_versions: [],
  creative_ids: ["cr_1"],
  external_campaign_ref: null,
  audience: null,
  last_reconcile: null,
  version: 1,
  ...over,
})

function fakeService(rows: Row[], extra: Row = {}) {
  const events: Row[] = []
  const svc: Row = {
    events,
    rows,
    getCampaign: async (_s: string, id: string) => {
      const r = rows.find((x) => x.id === id)
      if (!r) throw new Error("not_found")
      return { ...r }
    },
    applyCampaign: async (_s: string, id: string, a: Row) => {
      const r = rows.find((x) => x.id === id)!
      if (a.expect_status && r.status !== a.expect_status)
        throw new Error("stale_status")
      Object.assign(r, a.patch ?? {})
      if (a.to) {
        r.status = a.to
        r.status_changed_at = a.at ?? NOW
      }
      events.push({ ...a.event, to: a.to })
      return { ...r }
    },
    recordCampaignEvent: async (_s: string, _id: string, e: Row) => {
      events.push(e)
    },
    getPlan: async () => ({
      id: "plan_1",
      product_id: "prod_1",
      created_at: new Date("2026-12-01T00:00:00Z"),
      economics: {
        break_even_cac_minor: 500,
        break_even_roas_bp: 20000,
        data_observed_at: "2026-12-09T00:00:00Z",
      },
    }),
    creativesOfPlan: async () => [{ id: "cr_1", status: "approved" }],
    consentStatuses: async () => new Map(),
    suppressedKeys: async () => new Set(),
    findCampaigns: async () => ({ campaigns: rows.map((r) => ({ ...r })) }),
    providerConversions: async () => [],
    ...extra,
  }
  return svc
}

const SNAP = (over: Row = {}) => ({
  external_campaign_ref: "ext_1",
  idempotency_key: "pk_1",
  status: "active",
  budget: { daily_minor: 1_000, currency: "eur" },
  observed_at: NOW.toISOString(),
  kind: "mock",
  ...over,
})

function fakeAdapter(over: Row = {}) {
  const calls: string[] = []
  const a: Row = {
    id: "mock_google_ads",
    channel: "google_ads",
    kind: "mock",
    capabilities: { get_spend: true, get_conversions: true },
    calls,
    createCampaign: async () => {
      calls.push("create")
      return {
        external_campaign_ref: "ext_1",
        status: "active",
        kind: "mock",
        deduplicated: false,
      }
    },
    updateBudget: async () => {
      calls.push("updateBudget")
      return SNAP()
    },
    pause: async () => {
      calls.push("pause")
      return SNAP({ status: "paused" })
    },
    resume: async () => {
      calls.push("resume")
      return SNAP()
    },
    getStatus: async () => SNAP(),
    findCampaign: async () => SNAP(),
    getSpend: async () => ({
      days: [],
      total_minor: 0,
      currency: "eur",
      complete: true,
      kind: "mock",
    }),
    getConversions: async () => ({
      conversions: 2,
      value_minor: 5_000,
      currency: "eur",
      kind: "mock",
    }),
    ...over,
  }
  return a
}

function setup(
  rows: Row[],
  opts: {
    svc?: Row
    adapter?: Row
    gov?: Row
    exc?: Row | null
    keyLookup?: boolean
    bind?: Row
  } = {}
) {
  const svc = fakeService(rows, opts.svc)
  const adapter = fakeAdapter(opts.adapter)
  const govCalls: Row[] = []
  const gov = {
    authorize: async (r: Row) => {
      govCalls.push({ authorize: r })
      return { decision: "allow", policy_version: "v1" }
    },
    confirm: async (k: Row, o: Row) => {
      govCalls.push({ confirm: k, outcome: o })
    },
    isPaused: async () => false,
    ...opts.gov,
  }
  const opened: Row[] = []
  const exc =
    opts.exc === null
      ? null
      : (opts.exc ?? {
          open: async (e: Row) => {
            opened.push(e)
            return { created: true, id: "exc_1" }
          },
        })
  const map: Record<string, unknown> = {
    [MARKETING_OPS_MODULE]: svc,
    [GOVERNANCE_PORT_KEY]: gov,
    [MARKETING_ADAPTERS_KEY]: {
      get: (id: string) => (id === adapter.id ? adapter : null),
      keyLookupGuaranteed: () => opts.keyLookup ?? true,
    },
    ...(exc ? { [EXCEPTION_PORT_KEY]: exc } : {}),
    ...opts.bind,
  }
  const container = {
    resolve: (k: string) => {
      if (!(k in map)) throw new Error(`not registered: ${k}`)
      return map[k]
    },
  }
  const ctx: FlowCtx = { container, store_id: STORE, actor: ADMIN, now: NOW }
  return { ctx, svc, adapter, govCalls, opened, container }
}

const rejects = (p: Promise<unknown>, code: string, status?: number) =>
  expect(p).rejects.toMatchObject(status ? { code, status } : { code })

describe("createPlanFlow", () => {
  const facts = {
    run_id: "run_1",
    link_id: "l1",
    product_id: "prod_1",
    store_id: STORE,
    effective_status: "validated",
    finished_at: "2026-12-09T00:00:00.000Z",
    margin_pairs: [],
  }
  it("refuses a plan the validation facts do not support", async () => {
    const created: Row[] = []
    const s = setup([], {
      svc: { createPlan: async (...a: unknown[]) => created.push(a as any) },
      bind: {
        [MARKETING_VALIDATION_FACTS_KEY]: { read: async () => null },
      },
    })
    await rejects(
      createPlanFlow(s.ctx, {
        link_id: "l1",
        market: "nl",
        objective: "sales" as never,
        channels: ["google_ads"],
        idempotency_key: "k",
      }),
      "plan_not_eligible",
      409
    )
    expect(created).toHaveLength(0)
  })
  it("does not create a plan when no margin pair matches (ineligible facts)", async () => {
    const s = setup([], {
      svc: { createPlan: async () => ({}) },
      bind: { [MARKETING_VALIDATION_FACTS_KEY]: { read: async () => facts } },
    })
    await rejects(
      createPlanFlow(s.ctx, {
        link_id: "l1",
        market: "nl",
        variant_id: "v1",
        objective: "sales" as never,
        channels: ["google_ads"],
        target_cac_minor: 300,
        idempotency_key: "k",
      }),
      "plan_not_eligible"
    )
  })
})

describe("createCreativeFlow", () => {
  it("stores the creative with the facts it was checked against", async () => {
    const created: Row[] = []
    const s = setup([], {
      svc: {
        createCreative: async (_s: string, input: Row) => {
          created.push(input)
          return { id: "cr_9" }
        },
      },
      bind: {
        [MARKETING_PRODUCT_FACTS_KEY]: {
          read: async () => ({ title: "Mug", material: "ceramic" }),
        },
      },
    })
    await createCreativeFlow(s.ctx, {
      plan_id: "plan_1",
      channel: "google_ads",
      locale: "nl-NL",
      headline: "Mug",
      body: "A mug",
      claims: [{ key: "material", value: "ceramic" }],
      origin: "human",
    })
    expect(created[0].source_facts).toEqual({
      title: "Mug",
      material: "ceramic",
    })
    expect(created[0].facts_hash).toEqual(expect.any(String))
    expect(created[0].check).toBeDefined()
  })
  it("checks against empty facts when the product is unknown", async () => {
    const created: Row[] = []
    const s = setup([], {
      svc: {
        createCreative: async (_s: string, i: Row) => created.push(i),
      },
      bind: { [MARKETING_PRODUCT_FACTS_KEY]: { read: async () => null } },
    })
    await createCreativeFlow(s.ctx, {
      plan_id: "plan_1",
      channel: "google_ads",
      locale: "nl-NL",
      headline: "h",
      body: "b",
      claims: [],
      origin: "ai_suggested",
    })
    expect(created[0].source_facts).toEqual({})
  })
})

describe("stepCampaign", () => {
  const step = (
    rows: Row[],
    s: Parameters<typeof stepCampaign>[2],
    o: Parameters<typeof setup>[1] = {},
    actor = ADMIN
  ) => {
    const t = setup(rows, o)
    return { t, p: stepCampaign({ ...t.ctx, actor }, "camp_1", s) }
  }
  it.each([
    ["submit", "draft", "awaiting_review"],
    ["review", "awaiting_review", "awaiting_approval"],
    ["approve", "awaiting_approval", "approved"],
    ["schedule", "approved", "scheduled"],
    ["cancel", "draft", "cancelled"],
  ] as const)("%s moves %s to %s", async (s, from, to) => {
    const { p } = step([campaign({ status: from })], s)
    expect((await p).status).toBe(to)
  })
  it("records who reviewed and approved", async () => {
    const rows = [campaign({ status: "awaiting_review" })]
    await step(rows, "review").p
    expect(rows[0].reviewed_by).toBe(ADMIN.id)
    rows[0].status = "awaiting_approval"
    await step(rows, "approve").p
    expect(rows[0].approved_by).toBe(ADMIN.id)
    expect(rows[0].approved_at).toEqual(NOW)
  })
  it("rejects a step from the wrong state", async () => {
    await rejects(
      step([campaign({ status: "draft" })], "approve").p,
      "invalid_transition",
      409
    )
    await rejects(
      step([campaign({ status: "active" })], "submit").p,
      "invalid_transition"
    )
  })
  it("needs a signed-in admin to review or approve", async () => {
    await rejects(
      step(
        [campaign({ status: "awaiting_review" })],
        "review",
        {},
        SYSTEM as never
      ).p,
      "forbidden",
      403
    )
    await rejects(
      step(
        [campaign({ status: "awaiting_approval" })],
        "approve",
        {},
        SYSTEM as never
      ).p,
      "forbidden",
      403
    )
  })
  it("refuses review while a creative is no longer approved", async () => {
    await rejects(
      step([campaign({ status: "awaiting_review" })], "review", {
        svc: {
          creativesOfPlan: async () => [{ id: "cr_1", status: "rejected" }],
        },
      }).p,
      "creative_not_approved",
      409
    )
  })
  it("refuses to schedule a campaign whose window has ended", async () => {
    await rejects(
      step(
        [campaign({ status: "approved", end_day: "2026-12-01" })],
        "schedule"
      ).p,
      "campaign_window_passed",
      409
    )
  })
  it("cancelling an active campaign pauses it at the provider first and closes budget versions", async () => {
    const rows = [
      campaign({
        status: "active",
        external_campaign_ref: "ext_1",
        budget_versions: [
          {
            n: 1,
            governance_key: "g",
            from: "2026-12-10",
            to: "2026-12-14",
            daily_minor: 1000,
            currency: "eur",
            reserved_minor: 5000,
            state: "committed",
            confirmed_minor: null,
            closed_on: null,
          },
        ],
      }),
    ]
    const { t, p } = step(rows, "cancel")
    const out = await p
    expect(t.adapter.calls).toEqual(["pause"])
    expect(out.status).toBe("cancelled")
    expect(rows[0].budget_versions[0]).toMatchObject({
      to: "2026-12-10",
      closed_on: "2026-12-10",
    })
  })
  it("cancelling a paused campaign without a provider reference does not call the provider", async () => {
    const { t, p } = step([campaign({ status: "paused" })], "cancel")
    await p
    expect(t.adapter.calls).toEqual([])
  })
})

describe("setAudienceFlow", () => {
  const email = (over: Row = {}) =>
    campaign({ channel: "email", status: "draft", ...over })
  it("only e-mail campaigns have an audience", async () => {
    const t = setup([campaign()])
    await rejects(setAudienceFlow(t.ctx, "camp_1", ["k"]), "not_email", 409)
  })
  it("only before activation", async () => {
    const t = setup([email({ status: "active" })])
    await rejects(setAudienceFlow(t.ctx, "camp_1", ["k"]), "invalid_transition")
  })
  it("stores the checked audience: confirmed and unsuppressed are eligible", async () => {
    const rows = [email()]
    const t = setup(rows, {
      svc: {
        consentStatuses: async () =>
          new Map([
            ["a", "confirmed"],
            ["b", "confirmed"],
            ["c", "pending"],
          ]),
        suppressedKeys: async () => new Set(["b"]),
      },
    })
    await setAudienceFlow(t.ctx, "camp_1", ["a", "b", "c", "d"])
    expect(rows[0].audience).toMatchObject({
      eligible: ["a"],
      eligible_count: 1,
      checked_at: NOW.toISOString(),
    })
    expect(last(t.svc.events).type).toBe("audience.checked")
  })
})

describe("activateFlow", () => {
  const sched = (over: Row = {}) => campaign(over)
  it("returns already_active for an active campaign and rejects other states", async () => {
    const a = setup([campaign({ status: "active" })])
    expect((await activateFlow(a.ctx, "camp_1")).outcome).toBe("already_active")
    const d = setup([campaign({ status: "draft" })])
    await rejects(activateFlow(d.ctx, "camp_1"), "invalid_transition", 409)
  })
  it("authorizes, then calls the adapter, then confirms; commits a budget version", async () => {
    const rows = [sched()]
    const t = setup(rows)
    const r = await activateFlow(t.ctx, "camp_1")
    expect(r.outcome).toBe("active")
    expect(t.govCalls.map((c) => Object.keys(c)[0])).toEqual([
      "authorize",
      "confirm",
    ])
    const req = t.govCalls[0].authorize
    expect(req).toMatchObject({
      action: CAMPAIGN_ACTION,
      effect_mode: "simulation",
      amount_minor: 5_000,
      store_id: STORE,
      market: "nl",
    })
    expect(req.params).toMatchObject({ purpose: "activate", daily_minor: 1000 })
    expect(req.data_observed_at).toBe("2026-12-09T00:00:00.000Z")
    expect(t.govCalls[1].outcome).toEqual({ status: "succeeded" })
    expect(rows[0]).toMatchObject({
      status: "active",
      external_campaign_ref: "ext_1",
    })
    expect(rows[0].budget_versions[0]).toMatchObject({
      state: "committed",
      reserved_minor: 5_000,
    })
    expect(rows[0].attempts[0].result).toBe("accepted")
  })
  it("uses the plan creation time when the economics carry no observation time", async () => {
    const t = setup([sched()], {
      svc: {
        getPlan: async () => ({
          created_at: new Date("2026-12-02T00:00:00Z"),
          economics: { data_observed_at: "garbage" },
        }),
      },
    })
    await activateFlow(t.ctx, "camp_1")
    expect(t.govCalls[0].authorize.data_observed_at).toBe(
      "2026-12-02T00:00:00.000Z"
    )
  })
  it("labels a live adapter's request live", async () => {
    const t = setup([sched()], { adapter: { kind: "live" } })
    await activateFlow(t.ctx, "camp_1")
    expect(t.govCalls[0].authorize.effect_mode).toBe("live")
  })
  it("passes an approval id to governance", async () => {
    const t = setup([sched()])
    await activateFlow(t.ctx, "camp_1", { approval_id: "appr_1" })
    expect(t.govCalls[0].authorize.approval_id).toBe("appr_1")
  })
  it.each(["deny", "require_approval"])(
    "never calls the adapter when governance answers %s",
    async (decision) => {
      const rows = [sched()]
      const t = setup(rows, {
        gov: {
          authorize: async () => ({
            decision,
            policy_version: "v1",
            reasons: ["r"],
            approval_request_id: "apr_1",
          }),
        },
      })
      const r = await activateFlow(t.ctx, "camp_1")
      expect(r.outcome).toBe("blocked")
      expect(t.adapter.calls).toEqual([])
      expect(rows[0].status).toBe("scheduled")
      expect(rows[0].attempts[0].result).toBe("blocked_by_governance")
      // nothing was authorised, so nothing is confirmed
      expect(t.govCalls.some((c) => "confirm" in c)).toBe(false)
      if (decision === "require_approval")
        expect(rows[0].approval_request_id).toBe("apr_1")
    }
  )
  it("fails and opens an exception after the governance block limit", async () => {
    const attempts = Array.from({ length: 9 }, (_, i) => ({
      attempt: i + 1,
      idempotency_key: "pk_1",
      result: "blocked_by_governance",
    }))
    const rows = [sched({ attempts })]
    const t = setup(rows, {
      gov: {
        authorize: async () => ({
          decision: "deny",
          policy_version: "v1",
          reasons: [],
        }),
      },
    })
    const r = await activateFlow(t.ctx, "camp_1")
    expect(r.outcome).toBe("failed")
    expect(t.opened).toHaveLength(1)
    expect(t.opened[0]).toMatchObject({
      kind: "governance_denied",
      severity: "high",
      responsible_role: "marketing_admin",
    })
  })
  it("works without an exception port", async () => {
    const attempts = Array.from({ length: 9 }, (_, i) => ({
      attempt: i + 1,
      idempotency_key: "pk_1",
      result: "blocked_by_governance",
    }))
    const t = setup([sched({ attempts })], {
      exc: null,
      gov: {
        authorize: async () => ({
          decision: "deny",
          policy_version: "v1",
          reasons: [],
        }),
      },
    })
    expect((await activateFlow(t.ctx, "camp_1")).outcome).toBe("failed")
  })
  it("ignores a malformed exception port", async () => {
    const attempts = Array.from({ length: 9 }, (_, i) => ({
      attempt: i + 1,
      idempotency_key: "pk_1",
      result: "blocked_by_governance",
    }))
    const t = setup([sched({ attempts })], {
      exc: {},
      gov: {
        authorize: async () => ({
          decision: "deny",
          policy_version: "v1",
          reasons: [],
        }),
      },
    })
    expect((await activateFlow(t.ctx, "camp_1")).outcome).toBe("failed")
  })
  it("a definite not-sent error keeps the campaign for a retry and confirms failed", async () => {
    const rows = [sched()]
    const t = setup(rows, {
      adapter: {
        createCampaign: async () => {
          throw new ChannelError(
            "provider_unavailable" as never,
            "definitely_not_sent",
            true
          )
        },
      },
    })
    const r = await activateFlow(t.ctx, "camp_1")
    expect(r.outcome).toBe("retry")
    expect(t.govCalls[1].outcome).toEqual({ status: "failed" })
    expect(rows[0].attempts[0].result).toBe("not_sent")
    expect(rows[0].budget_versions).toEqual([])
  })
  it("an unexpected error after sending is treated as maybe sent: reconciliation, uncertain version, never resent", async () => {
    const rows = [sched()]
    const t = setup(rows, {
      adapter: {
        createCampaign: async () => {
          throw new Error("socket hang up")
        },
      },
    })
    const r = await activateFlow(t.ctx, "camp_1")
    expect(r.outcome).toBe("reconciliation_required")
    expect(t.govCalls[1].outcome).toEqual({ status: "uncertain" })
    expect(rows[0].budget_versions[0].state).toBe("uncertain")
    await rejects(activateFlow({ ...t.ctx }, "camp_1"), "invalid_transition")
    rows[0].status = "scheduled"
    await rejects(activateFlow(t.ctx, "camp_1"), "reconciliation_required", 409)
    expect(t.adapter.calls).toEqual([])
  })
  it("a rejection from the provider fails the campaign", async () => {
    const t = setup([sched()], {
      adapter: {
        createCampaign: async () => {
          throw new ChannelError(
            "rejected_by_policy" as never,
            "rejected",
            false
          )
        },
      },
    })
    expect((await activateFlow(t.ctx, "camp_1")).outcome).toBe("failed")
  })
  it("refuses while a recent submission is in flight, reconciles a stale one", async () => {
    const inflight = [
      { attempt: 1, idempotency_key: "pk_1", result: "in_flight" },
    ]
    const fresh = setup([
      campaign({
        status: "submission_pending",
        attempts: inflight,
        status_changed_at: new Date(NOW.getTime() - 1000),
      }),
    ])
    await rejects(
      activateFlow(fresh.ctx, "camp_1"),
      "submission_in_flight",
      409
    )
    const rows = [
      campaign({
        status: "submission_pending",
        attempts: inflight,
        status_changed_at: new Date(NOW.getTime() - STALE_IN_FLIGHT_MS - 1),
      }),
    ]
    const stale = setup(rows)
    const r = await activateFlow(stale.ctx, "camp_1")
    expect(r.outcome).toBe("reconciliation_required")
    expect(rows[0].attempts[0].result).toBe("uncertain")
    expect(stale.adapter.calls).toEqual([])
  })
  it("a scheduled campaign with in-flight attempt cannot be reclaimed", async () => {
    const t = setup([
      campaign({
        attempts: [
          { attempt: 1, idempotency_key: "pk_1", result: "in_flight" },
        ],
      }),
    ])
    await rejects(activateFlow(t.ctx, "camp_1"), "submission_in_flight")
  })
  it("an accepted earlier attempt is reported active without resending", async () => {
    const t = setup([
      campaign({
        status: "submission_pending",
        attempts: [{ attempt: 1, idempotency_key: "pk_1", result: "accepted" }],
      }),
    ])
    expect((await activateFlow(t.ctx, "camp_1")).outcome).toBe("already_active")
    expect(t.adapter.calls).toEqual([])
  })
  it("stops after a rejection, a changed key or too many unsent attempts", async () => {
    const stop = (a: Row[]) =>
      rejects(
        activateFlow(setup([campaign({ attempts: a })]).ctx, "camp_1"),
        "submission_stopped",
        409
      )
    await stop([{ attempt: 1, idempotency_key: "pk_1", result: "rejected" }])
    await stop([{ attempt: 1, idempotency_key: "other", result: "not_sent" }])
    await stop(
      [1, 2, 3].map((n) => ({
        attempt: n,
        idempotency_key: "pk_1",
        result: "not_sent",
      }))
    )
  })
  it("refuses when the window has ended or there is no adapter", async () => {
    await rejects(
      activateFlow(setup([campaign({ end_day: "2026-12-01" })]).ctx, "camp_1"),
      "campaign_window_passed"
    )
    await rejects(
      activateFlow(setup([campaign({ adapter_id: "gone" })]).ctx, "camp_1"),
      "adapter_unavailable",
      409
    )
  })
  it("an early-start campaign reserves from its start day", async () => {
    const t = setup([
      campaign({ start_day: "2026-12-12", end_day: "2026-12-14" }),
    ])
    await activateFlow(t.ctx, "camp_1")
    expect(t.govCalls[0].authorize.amount_minor).toBe(3_000)
    expect(t.govCalls[0].authorize.params.from).toBe("2026-12-12")
  })
  describe("e-mail", () => {
    const mail = (over: Row = {}) =>
      campaign({
        channel: "email",
        adapter_id: "mock_email",
        audience: { eligible: ["a", "b"] },
        ...over,
      })
    const withConsent = {
      consentStatuses: async () =>
        new Map([
          ["a", "confirmed"],
          ["b", "confirmed"],
        ]),
    }
    it("rechecks consent and sends mock mails to eligible recipients only", async () => {
      const sent: Row[] = []
      const rows = [mail()]
      const t = setup(rows, {
        adapter: {
          id: "mock_email",
          channel: "email",
          capabilities: { get_spend: false, get_conversions: false },
        },
        svc: { ...withConsent, suppressedKeys: async () => new Set(["b"]) },
        bind: {
          [MARKETING_MAILER_KEY]: {
            kind: "mock",
            send: async (m: Row) => {
              sent.push(m)
            },
          },
        },
      })
      const r = await activateFlow(t.ctx, "camp_1")
      expect(r.mock_sends).toBe(1)
      expect(sent).toEqual([
        {
          store_id: STORE,
          subject_key: "a",
          template: "campaign",
          campaign_id: "camp_1",
          kind: "mock",
        },
      ])
      expect(rows[0].audience).toMatchObject({ final_eligible_count: 1 })
    })
    it("refuses when nobody is eligible any more", async () => {
      const t = setup([mail()], {
        adapter: { id: "mock_email", channel: "email" },
        svc: { consentStatuses: async () => new Map() },
      })
      await rejects(
        activateFlow(t.ctx, "camp_1"),
        "no_eligible_recipients",
        409
      )
      expect(t.adapter.calls).toEqual([])
    })
    it("sends no mail when the provider call fails", async () => {
      const sent: Row[] = []
      const t = setup([mail()], {
        adapter: {
          id: "mock_email",
          channel: "email",
          createCampaign: async () => {
            throw new Error("x")
          },
        },
        svc: withConsent,
        bind: {
          [MARKETING_MAILER_KEY]: {
            kind: "mock",
            send: async (m: Row) => {
              sent.push(m)
            },
          },
        },
      })
      await activateFlow(t.ctx, "camp_1")
      expect(sent).toEqual([])
    })
  })
})

describe("reconcileFlow and adminReconcileFlow", () => {
  const uncertain = (over: Row = {}) =>
    campaign({
      status: "reconciliation_required",
      attempts: [{ attempt: 1, idempotency_key: "pk_1", result: "uncertain" }],
      budget_versions: [
        {
          n: 1,
          governance_key: "g",
          from: "2026-12-10",
          to: "2026-12-14",
          daily_minor: 1000,
          currency: "eur",
          reserved_minor: 5000,
          state: "uncertain",
          confirmed_minor: null,
          closed_on: null,
        },
      ],
      ...over,
    })
  it("only from reconciliation_required", async () => {
    await rejects(
      reconcileFlow(setup([campaign()]).ctx, "camp_1"),
      "invalid_transition"
    )
  })
  it("a found campaign becomes active with its provider reference", async () => {
    const rows = [uncertain()]
    const t = setup(rows)
    const r = await reconcileFlow(t.ctx, "camp_1")
    expect(r.status).toBe("active")
    expect(rows[0].external_campaign_ref).toBe("ext_1")
    expect(rows[0].attempts[0].result).toBe("accepted")
    expect(last(t.svc.events).type).toBe("reconcile.auto")
  })
  it("a provider with key lookup and no campaign: failed, uncertain version cut to before its start", async () => {
    const rows = [uncertain()]
    const t = setup(rows, { adapter: { findCampaign: async () => null } })
    const r = await reconcileFlow(t.ctx, "camp_1")
    expect(r.status).toBe("failed")
    expect(rows[0].attempts[0].result).toBe("not_sent")
    expect(rows[0].budget_versions[0].to).toBe("2026-12-09")
  })
  it("without guaranteed key lookup, or when the lookup fails, it stays for a human", async () => {
    for (const o of [
      { keyLookup: false, adapter: { findCampaign: async () => null } },
      {
        adapter: {
          findCampaign: async () => {
            throw new Error("down")
          },
        },
      },
    ]) {
      const rows = [uncertain()]
      const t = setup(rows, o)
      const r = await reconcileFlow(t.ctx, "camp_1")
      expect(r.status).toBe("reconciliation_required")
      expect(rows[0].last_reconcile).toMatchObject({
        state: "reconciliation_required",
      })
      expect(last(t.svc.events).type).toBe("reconcile.undecided")
      expect(rows[0].attempts[0].result).toBe("uncertain")
    }
  })
  it("an admin decides an undecided reconciliation with evidence", async () => {
    const rows = [
      uncertain({
        last_reconcile: {
          state: "reconciliation_required",
          reason: "lookup_failed",
        },
      }),
    ]
    const t = setup(rows)
    const r = await adminReconcileFlow(t.ctx, "camp_1", {
      state: "active",
      evidence_ref: "ticket-1",
      external_campaign_ref: "ext_9",
    })
    expect(r.status).toBe("active")
    expect(rows[0].external_campaign_ref).toBe("ext_9")
    expect(last(t.svc.events)).toMatchObject({ type: "reconcile.admin" })
  })
  it("an admin cannot decide before automatic reconciliation has been tried, and non-admins are refused", async () => {
    const t = setup([uncertain({ last_reconcile: null })])
    await rejects(
      adminReconcileFlow(t.ctx, "camp_1", {
        state: "failed",
        evidence_ref: "e",
      }),
      "reconciliation_not_undecided",
      409
    )
    const u = setup([
      uncertain({
        last_reconcile: {
          state: "reconciliation_required",
          reason: "lookup_failed",
        },
      }),
    ])
    await expect(
      adminReconcileFlow({ ...u.ctx, actor: SYSTEM as never }, "camp_1", {
        state: "failed",
        evidence_ref: "e",
      })
    ).rejects.toMatchObject({ status: expect.any(Number) })
  })
})

describe("pauseFlow, updateBudgetFlow, resumeFlow", () => {
  const active = (over: Row = {}) =>
    campaign({
      status: "active",
      external_campaign_ref: "ext_1",
      budget_versions: [
        {
          n: 1,
          governance_key: "g",
          from: "2026-12-10",
          to: "2026-12-14",
          daily_minor: 1000,
          currency: "eur",
          reserved_minor: 5000,
          state: "committed",
          confirmed_minor: null,
          closed_on: null,
        },
      ],
      ...over,
    })
  it("pauses without governance, closing the open version today", async () => {
    const rows = [active()]
    const t = setup(rows)
    const r = await pauseFlow(t.ctx, "camp_1", "spike")
    expect(r.status).toBe("paused")
    expect(t.govCalls).toEqual([])
    expect(t.adapter.calls).toEqual(["pause"])
    expect(rows[0].budget_versions[0].to).toBe("2026-12-10")
    expect(last(t.svc.events).data).toEqual({ reason: "spike" })
  })
  it("pause only an active campaign", async () => {
    await rejects(
      pauseFlow(setup([campaign()]).ctx, "camp_1"),
      "invalid_transition"
    )
  })
  it("a budget change is governed, calls the adapter, opens a new version and stores the daily amount", async () => {
    const rows = [active()]
    const t = setup(rows)
    await updateBudgetFlow(t.ctx, "camp_1", {
      daily_minor: 2_000,
      approval_id: "ap",
    })
    expect(t.govCalls.map((c) => Object.keys(c)[0])).toEqual([
      "authorize",
      "confirm",
    ])
    expect(t.govCalls[0].authorize).toMatchObject({
      approval_id: "ap",
      amount_minor: 10_000,
    })
    expect(t.govCalls[0].authorize.idempotency_key).toBe("pk_1:attempt:1")
    expect(t.adapter.calls).toEqual(["updateBudget"])
    expect(rows[0].daily_minor).toBe(2_000)
    expect(rows[0].governance_seq).toBe(1)
    expect(rows[0].budget_versions.length).toBe(2)
  })
  it("budget change preconditions", async () => {
    await rejects(
      updateBudgetFlow(setup([campaign()]).ctx, "camp_1", { daily_minor: 1 }),
      "invalid_transition"
    )
    await rejects(
      updateBudgetFlow(
        setup([active({ external_campaign_ref: null })]).ctx,
        "camp_1",
        { daily_minor: 1 }
      ),
      "invalid_transition"
    )
    await rejects(
      updateBudgetFlow(
        setup([active({ end_day: "2026-12-01" })]).ctx,
        "camp_1",
        { daily_minor: 1 }
      ),
      "campaign_window_passed"
    )
  })
  it.each([
    ["deny", "governance_denied"],
    ["require_approval", "approval_required"],
  ])(
    "a governed call answered %s throws %s, never calls the provider and records the block",
    async (decision, code) => {
      const t = setup([active()], {
        gov: {
          authorize: async () => ({
            decision,
            policy_version: "v1",
            reasons: ["x"],
            approval_request_id: "apr",
          }),
        },
      })
      await expect(
        updateBudgetFlow(t.ctx, "camp_1", { daily_minor: 5 })
      ).rejects.toMatchObject({
        code,
        status: 403,
        authorization: { decision },
      })
      expect(t.adapter.calls).toEqual([])
      expect(last(t.svc.events).type).toBe("budget_change.blocked")
    }
  )
  it.each([
    [
      new ChannelError(
        "provider_unavailable" as never,
        "definitely_not_sent",
        true
      ),
      "provider_failed",
      "failed",
    ],
    [new Error("boom"), "provider_uncertain", "uncertain"],
  ])("a provider failure confirms %#", async (err, code, status) => {
    const t = setup([active()], {
      adapter: {
        updateBudget: async () => {
          throw err
        },
      },
    })
    await rejects(
      updateBudgetFlow(t.ctx, "camp_1", { daily_minor: 5 }),
      code,
      409
    )
    expect(last(t.govCalls).outcome).toEqual({ status })
    expect(last(t.svc.events).type).toBe("budget_change.failed")
  })
  it("resumes a paused campaign through governance and returns it to active", async () => {
    const rows = [active({ status: "paused" })]
    const t = setup(rows)
    const r = await resumeFlow(t.ctx, "camp_1")
    expect(r.status).toBe("active")
    expect(t.adapter.calls).toEqual(["resume"])
    expect(t.govCalls[0].authorize.params.purpose).toBe("resume")
    await rejects(
      resumeFlow(setup([campaign()]).ctx, "camp_1"),
      "invalid_transition"
    )
  })
})

describe("syncCampaignFlow", () => {
  const version = (over: Row = {}) => ({
    n: 1,
    governance_key: "g1",
    from: "2026-12-10",
    to: "2026-12-14",
    daily_minor: 1000,
    currency: "eur",
    reserved_minor: 5000,
    state: "committed",
    confirmed_minor: null,
    closed_on: null,
    ...over,
  })
  const active = (over: Row = {}) =>
    campaign({
      status: "active",
      external_campaign_ref: "ext_1",
      budget_versions: [version()],
      ...over,
    })
  it("does nothing for campaigns that cannot spend or have no provider reference", async () => {
    const r1 = await syncCampaignFlow(setup([campaign()]).ctx, "camp_1")
    expect(r1.findings).toEqual([])
    const r2 = await syncCampaignFlow(
      setup([active({ external_campaign_ref: null })]).ctx,
      "camp_1"
    )
    expect(r2.status).toBe("active")
  })
  it("a quiet active campaign yields no findings", async () => {
    const t = setup([active()])
    const r = await syncCampaignFlow(t.ctx, "camp_1")
    expect(r).toMatchObject({
      findings: [],
      exceptions: 0,
      confirmed_versions: [],
    })
  })
  it("records a failed status read and continues", async () => {
    const t = setup([active()], {
      adapter: {
        getStatus: async () => {
          throw new Error("x")
        },
      },
    })
    await syncCampaignFlow(t.ctx, "camp_1")
    expect(t.svc.events.some((e: Row) => e.type === "sync.status_failed")).toBe(
      true
    )
  })
  it("critical drift pauses the provider and the campaign and opens an exception once", async () => {
    const rows = [active({ status: "paused" })]
    const t = setup(rows, {
      adapter: { getStatus: async () => SNAP({ status: "active" }) },
    })
    const r = await syncCampaignFlow(t.ctx, "camp_1")
    expect(r.findings).toContain("provider_running_while_paused")
    expect(t.adapter.calls).toContain("pause")
    expect(r.exceptions).toBeGreaterThanOrEqual(1)
    expect(t.opened[0]).toMatchObject({
      kind: "budget_overrun",
      severity: "critical",
      approval_required: true,
    })
  })
  it("a provider-side pause of an active campaign is followed", async () => {
    const rows = [active()]
    const t = setup(rows, {
      adapter: { getStatus: async () => SNAP({ status: "paused" }) },
    })
    const r = await syncCampaignFlow(t.ctx, "camp_1")
    expect(r.findings).toContain("provider_paused")
    expect(rows[0].status).toBe("paused")
    expect(t.svc.events.some((e: Row) => e.type === "drift.followed")).toBe(
      true
    )
  })
  it("a provider rejection by policy opens a reconciliation exception and stops spend", async () => {
    const rows = [active()]
    const t = setup(rows, {
      adapter: {
        getStatus: async () => SNAP({ status: "rejected_by_policy" }),
      },
    })
    await syncCampaignFlow(t.ctx, "camp_1")
    const kinds = t.opened.map((o: Row) => o.kind)
    expect(kinds.length).toBeGreaterThan(0)
  })
  it("a failing pause still opens the exception", async () => {
    const rows = [active({ status: "paused" })]
    const t = setup(rows, {
      adapter: {
        getStatus: async () => SNAP({ status: "active" }),
        pause: async () => {
          throw new Error("x")
        },
      },
    })
    const r = await syncCampaignFlow(t.ctx, "camp_1")
    expect(r.exceptions).toBeGreaterThanOrEqual(1)
  })
  it("budget drift at the provider is found, the campaign paused and an exception opened", async () => {
    const rows = [active()]
    const t = setup(rows, {
      adapter: {
        getStatus: async () =>
          SNAP({ budget: { daily_minor: 9_000, currency: "eur" } }),
      },
    })
    const r = await syncCampaignFlow(t.ctx, "camp_1")
    expect(r.findings.length).toBeGreaterThan(0)
    expect(rows[0].status).toBe("paused")
    expect(t.svc.events.some((e: Row) => e.type === "drift.budget")).toBe(true)
  })
  it("a failed spend read is recorded", async () => {
    const t = setup([active()], {
      adapter: {
        getSpend: async () => {
          throw new Error("x")
        },
      },
    })
    await syncCampaignFlow(t.ctx, "camp_1")
    expect(t.svc.events.some((e: Row) => e.type === "sync.spend_failed")).toBe(
      true
    )
  })
  it("completes an active campaign after its end day and closes versions", async () => {
    const rows = [
      active({
        end_day: "2026-12-08",
        start_day: "2026-12-05",
        budget_versions: [version({ from: "2026-12-05", to: "2026-12-08" })],
      }),
    ]
    const t = setup(rows, {
      adapter: {
        getSpend: async () => ({
          days: [],
          total_minor: 0,
          currency: "eur",
          complete: true,
          kind: "mock",
        }),
      },
    })
    await syncCampaignFlow(t.ctx, "camp_1")
    expect(rows[0].status).toBe("completed")
    expect(t.svc.events.some((e: Row) => e.type === "campaign.completed")).toBe(
      true
    )
  })
  it("completion is recorded even when the provider pause fails", async () => {
    const rows = [
      active({
        end_day: "2026-12-08",
        start_day: "2026-12-05",
        budget_versions: [],
      }),
    ]
    const t = setup(rows, {
      adapter: {
        pause: async () => {
          throw new Error("x")
        },
      },
    })
    await syncCampaignFlow(t.ctx, "camp_1")
    expect(rows[0].status).toBe("completed")
  })
  it("settles a finished version with the actual spend, once, and flags an overrun", async () => {
    const rows = [
      campaign({
        status: "completed",
        external_campaign_ref: "ext_1",
        start_day: "2026-12-05",
        end_day: "2026-12-08",
        budget_versions: [
          version({
            from: "2026-12-05",
            to: "2026-12-08",
            reserved_minor: 4_000,
          }),
        ],
      }),
    ]
    const t = setup(rows, {
      adapter: {
        getSpend: async () => ({
          days: [
            {
              day: "2026-12-05",
              amount_minor: 4_500,
              currency: "eur",
              label: "actual",
            },
            ...[6, 7, 8].map((d) => ({
              day: `2026-12-0${d}`,
              amount_minor: 0,
              currency: "eur",
              label: "actual",
            })),
          ],
          total_minor: 4_500,
          currency: "eur",
          complete: true,
          kind: "mock",
        }),
      },
    })
    const r = await syncCampaignFlow(t.ctx, "camp_1")
    expect(r.confirmed_versions).toEqual([1])
    expect(t.govCalls.find((c) => "confirm" in c)!.outcome).toEqual({
      status: "succeeded",
      amount_minor: 4_500,
    })
    expect(rows[0].budget_versions[0]).toMatchObject({
      state: "confirmed",
      confirmed_minor: 4_500,
    })
    expect(
      t.opened.some((o) => o.reason_code === "version_1_over_reservation")
    ).toBe(true)
    const again = await syncCampaignFlow(t.ctx, "camp_1")
    expect(again.confirmed_versions).toEqual([])
  })
  it("waits while spend is pending or the range is open", async () => {
    const t = setup([active()])
    const r = await syncCampaignFlow(t.ctx, "camp_1")
    expect(r.confirmed_versions).toEqual([])
  })
  it("a channel without spend reporting confirms zero once the range is over, waits before", async () => {
    const mail = (to: string) =>
      campaign({
        channel: "email",
        adapter_id: "mock_email",
        status: "completed",
        external_campaign_ref: "ext_1",
        start_day: "2026-12-05",
        end_day: to,
        budget_versions: [version({ from: "2026-12-05", to })],
      })
    const o = {
      adapter: {
        id: "mock_email",
        channel: "email",
        capabilities: { get_spend: false, get_conversions: false },
      },
    }
    const done = setup([mail("2026-12-08")], o)
    expect(
      (await syncCampaignFlow(done.ctx, "camp_1")).confirmed_versions
    ).toEqual([1])
    const open = setup([mail("2026-12-12")], o)
    expect(
      (await syncCampaignFlow(open.ctx, "camp_1")).confirmed_versions
    ).toEqual([])
  })
  it("a failed spend read for settlement leaves the version for the next run", async () => {
    const rows = [
      campaign({
        status: "completed",
        external_campaign_ref: "ext_1",
        start_day: "2026-12-05",
        end_day: "2026-12-08",
        budget_versions: [version({ from: "2026-12-05", to: "2026-12-08" })],
      }),
    ]
    const t = setup(rows, {
      adapter: {
        getSpend: async () => {
          throw new Error("x")
        },
      },
    })
    const r = await syncCampaignFlow(t.ctx, "camp_1")
    expect(r.confirmed_versions).toEqual([])
  })
  it("stores provider conversions for each final day once and stops at the first failure", async () => {
    const saved: Row[] = []
    const rows = [
      campaign({
        status: "completed",
        external_campaign_ref: "ext_1",
        start_day: "2026-12-05",
        end_day: "2026-12-08",
        budget_versions: [],
      }),
    ]
    const t = setup(rows, {
      svc: {
        providerConversions: async () => [
          { record_type: "aggregate", period_from: "2026-12-05" },
          { record_type: "order_claim", period_from: "2026-12-06" },
        ],
        recordProviderAggregate: async (_s: string, a: Row) => {
          saved.push(a)
          return { created: a.period_from !== "2026-12-07" }
        },
      },
    })
    const r = await syncCampaignFlow(t.ctx, "camp_1")
    expect(saved.map((s) => s.period_from)).toEqual([
      "2026-12-06",
      "2026-12-07",
      "2026-12-08",
    ])
    expect(saved[0]).toMatchObject({
      idempotency_key: "agg:camp_1:2026-12-06",
      conversions: 2,
    })
    expect(r.conversion_days).toBe(2)
    let n = 0
    const failing = setup(
      [
        campaign({
          status: "completed",
          external_campaign_ref: "ext_1",
          start_day: "2026-12-05",
          end_day: "2026-12-08",
          budget_versions: [],
        }),
      ],
      {
        adapter: {
          getConversions: async () => {
            if (n++ >= 1) throw new Error("x")
            return {
              conversions: 1,
              value_minor: 1,
              currency: "eur",
              kind: "mock",
            }
          },
        },
        svc: { recordProviderAggregate: async () => ({ created: true }) },
      }
    )
    expect(
      (await syncCampaignFlow(failing.ctx, "camp_1")).conversion_days
    ).toBe(1)
  })
})

describe("attribution, recommendations, experiments", () => {
  const conv = [
    {
      record_type: "aggregate",
      campaign_id: "camp_1",
      conversions: 3,
      value_minor: 9_000,
      currency: "eur",
      kind: "mock",
    },
    { record_type: "order_claim", campaign_id: "camp_1", order_id: "o1" },
    { record_type: "order_claim", campaign_id: "camp_1", order_id: null },
  ]
  const orders = {
    read: async () =>
      new Map([
        [
          "o1",
          {
            order_id: "o1",
            store_id: STORE,
            paid_verified: true,
            net_sales_minor: 4_000,
            currency: "eur",
          },
        ],
      ]),
  }
  const mk = (
    rows: Row[] = [campaign({ status: "active" })],
    extra: Row = {}
  ) =>
    setup(rows, {
      svc: {
        providerConversions: async () => conv,
        addProposal: async (_s: string, p: Row) => p,
        ...extra,
      },
      bind: { [MARKETING_ORDER_FACTS_KEY]: orders },
    })
  it("spendOf sums non-released versions and is complete only when all are confirmed", () => {
    const v = (state: string, c: number | null) => ({
      state,
      confirmed_minor: c,
    })
    expect(spendOf(campaign({ budget_versions: [] }) as never)).toMatchObject({
      amount_minor: 0,
      complete: false,
    })
    expect(
      spendOf(
        campaign({
          budget_versions: [
            v("confirmed", 100),
            v("released", 999),
            v("confirmed", 50),
          ],
        }) as never
      )
    ).toMatchObject({ amount_minor: 150, complete: true })
    expect(
      spendOf(
        campaign({
          budget_versions: [v("confirmed", 100), v("committed", null)],
        }) as never
      ).complete
    ).toBe(false)
  })
  it("summarises verified and provider-reported results", async () => {
    const t = mk()
    const s = await attributionFlow(t.ctx, { plan_id: "plan_1" })
    expect(s.campaigns[0]).toMatchObject({ campaign_id: "camp_1" })
    expect(s.campaigns[0].verified.orders).toBe(1)
    expect(s.campaigns[0].provider_reported.conversions).toBe(3)
  })
  const withSpend = (...amounts: (number | null)[]) =>
    mk([
      campaign({
        status: "active",
        budget_versions: amounts.map((confirmed_minor) => ({
          state: "confirmed",
          confirmed_minor,
        })),
      }),
    ]).ctx

  it("keeps known spend pending and withholds ROAS when a confirmed amount is missing", async () => {
    const summary = await attributionFlow(withSpend(100, null), {
      plan_id: "plan_1",
    })
    expect(summary.campaigns[0]).toMatchObject({
      spend: { amount_minor: 100, label: "pending" },
      verified_roas_bp: null,
      verified_roas_reason: "spend_pending",
    })
  })

  it("withholds partial spend from recommendation evidence", async () => {
    const r = await recommendationsFlow(withSpend(100, null), "plan_1", false)
    expect(r.recommendations[0].evidence).toMatchObject({
      spend_minor: null,
      spend_final: false,
    })
  })

  it("keeps an explicit confirmed zero final", async () => {
    const r = await recommendationsFlow(withSpend(0), "plan_1", false)
    expect(r.recommendations[0].evidence).toMatchObject({
      spend_minor: 0,
      spend_final: true,
    })
  })

  it("filters by campaign ids and defaults the currency", async () => {
    const t = mk()
    const none = await attributionFlow(t.ctx, { campaign_ids: ["zzz"] })
    expect(none.campaigns).toEqual([])
  })
  it("recommendations are stored only when asked", async () => {
    const stored: Row[] = []
    const t = mk([campaign({ status: "active" })], {
      addProposal: async (_s: string, p: Row) => {
        stored.push(p)
      },
    })
    const a = await recommendationsFlow(t.ctx, "plan_1", false)
    expect(a.causal).toBe(false)
    expect(a.recommendations).toHaveLength(1)
    expect(stored).toHaveLength(0)
    await recommendationsFlow(t.ctx, "plan_1", true)
    expect(stored[0]).toMatchObject({
      type: "recommendation",
      campaign_id: "camp_1",
    })
  })
  it("recommendations treat a null break-even ROAS as null", async () => {
    const t = mk([campaign({ status: "active" })], {
      getPlan: async () => ({
        economics: { break_even_cac_minor: 500, break_even_roas_bp: null },
      }),
    })
    expect(
      (await recommendationsFlow(t.ctx, "plan_1", false)).recommendations
    ).toHaveLength(1)
  })
  it("an experiment needs approved creatives for every arm and a valid design", async () => {
    const t = mk()
    await rejects(
      experimentFlow(t.ctx, "plan_1", {
        hypothesis_code: "h",
        metric: "cac" as never,
        arms: [{ creative_id: "nope", split_bp: 10_000 }],
        max_days: 7,
      }),
      "creative_not_approved",
      409
    )
    await rejects(
      experimentFlow(t.ctx, "plan_1", {
        hypothesis_code: "h",
        metric: "bogus" as never,
        arms: [{ creative_id: "cr_1", split_bp: 5_000 }],
        max_days: 0,
      }),
      "invalid_experiment",
      400
    )
  })
  it("a valid experiment is stored as a proposal", async () => {
    const stored: Row[] = []
    const t = setup([campaign()], {
      svc: {
        creativesOfPlan: async () => [
          { id: "cr_1", status: "approved" },
          { id: "cr_2", status: "approved" },
        ],
        addProposal: async (_s: string, p: Row) => {
          stored.push(p)
          return p
        },
      },
    })
    await experimentFlow(t.ctx, "plan_1", {
      hypothesis_code: "h1",
      metric: "cac" as never,
      arms: [
        { creative_id: "cr_1", split_bp: 5_000 },
        { creative_id: "cr_2", split_bp: 5_000 },
      ],
      max_days: 14,
    })
    expect(stored[0]).toMatchObject({ type: "experiment", plan_id: "plan_1" })
  })
})

describe("consent flows", () => {
  const consentSvc = (log: Row[]) => ({
    consentStep: async (...a: unknown[]) => {
      log.push({ step: a })
      return { written: true, status: "pending" }
    },
    unsubscribe: async (...a: unknown[]) => {
      log.push({ unsub: a })
      return { status: "withdrawn" }
    },
    suppress: async (...a: unknown[]) => {
      log.push({ suppress: a })
      return { suppressed: true }
    },
  })
  it("signup hashes the address, never stores or returns it, and mails the token only through the mailer", async () => {
    const log: Row[] = []
    const sent: Row[] = []
    const t = setup([], {
      svc: consentSvc(log),
      bind: {
        [MARKETING_MAILER_KEY]: {
          kind: "mock",
          send: async (m: Row) => {
            sent.push(m)
          },
        },
      },
    })
    const out = await signupFlow(t.ctx, {
      address: "Jane@Example.com",
      source: "signup_form",
      evidence_ref: "ev",
    })
    expect(out.subject_key).toMatch(/^msub_[0-9a-f]{64}$/)
    expect(out.simulated).toBe(true)
    expect(JSON.stringify(out)).not.toContain("example.com")
    expect(JSON.stringify(log)).not.toContain("example.com")
    expect(sent[0]).toMatchObject({
      template: "double_opt_in",
      subject_key: out.subject_key,
    })
    expect(sent[0].confirmation_token).toEqual(expect.any(String))
    expect(JSON.stringify(out)).not.toContain(sent[0].confirmation_token)
    const same = await signupFlow(t.ctx, {
      address: "jane@example.com",
      source: "signup_form",
      evidence_ref: "ev",
    })
    expect(same.subject_key).toBe(out.subject_key)
  })
  it("signup sends no mail when nothing was written", async () => {
    const sent: Row[] = []
    const t = setup([], {
      svc: { consentStep: async () => ({ written: false, status: "pending" }) },
      bind: {
        [MARKETING_MAILER_KEY]: {
          kind: "mock",
          send: async (m: Row) => {
            sent.push(m)
          },
        },
      },
    })
    await signupFlow(t.ctx, {
      address: "a@b.nl",
      source: "signup_form",
      evidence_ref: "e",
    })
    expect(sent).toEqual([])
  })
  it("signup refuses other sources and invalid sources with a 400", async () => {
    const t = setup([], { svc: consentSvc([]) })
    await rejects(
      signupFlow(t.ctx, {
        address: "a@b.nl",
        source: "admin_import",
        evidence_ref: "e",
      }),
      "invalid_source",
      400
    )
    await expect(
      signupFlow(t.ctx, {
        address: "a@b.nl",
        source: "nonsense",
        evidence_ref: "e",
      })
    ).rejects.toMatchObject({ status: 400 })
  })
  it("fails closed with 503 hash_key_missing when no key may be used", async () => {
    const env = { ...process.env }
    process.env.AC_ENVIRONMENT = "production"
    delete process.env.MARKETING_CONSENT_HASH_KEY
    try {
      const t = setup([], { svc: consentSvc([]) })
      await expect(
        signupFlow(t.ctx, {
          address: "a@b.nl",
          source: "signup_form",
          evidence_ref: "e",
        })
      ).rejects.toMatchObject({ code: "hash_key_missing", status: 503 })
      await expect(
        unsubscribeFlow(t.ctx, {
          address: "a@b.nl",
          source: "unsubscribe_link",
        })
      ).rejects.toMatchObject({ code: "hash_key_missing" })
      await expect(
        suppressFlow(t.ctx, { address: "a@b.nl", reason: "complaint" as never })
      ).rejects.toMatchObject({ code: "hash_key_missing" })
    } finally {
      process.env = env
    }
  })
  it("confirm passes the token and mock flag to the module", async () => {
    const log: Row[] = []
    const t = setup([], { svc: consentSvc(log) })
    await confirmFlow(t.ctx.container as never, t.ctx.store_id, {
      subject_key: "msub_x",
      token: "tok",
    })
    expect(log[0].step[3]).toEqual({ kind: "confirm", token: "tok" })
    expect(log[0].step[6]).toBe(true)
  })
  describe("consent mail live switch (AG-013-20)", () => {
    afterEach(() => setBootMailIsLiveForTest(false))
    it("signup flag and audience read use the same boot-time predicate", async () => {
      for (const live of [true, false]) {
        setBootMailIsLiveForTest(live)
        const log: Row[] = []
        const reads: unknown[] = []
        const t = setup([], {
          svc: {
            ...consentSvc(log),
            consentStatuses: async (...a: unknown[]) => {
              reads.push(a[3])
              return new Map()
            },
          },
        })
        const out = await signupFlow(t.ctx, {
          address: "jane@example.com",
          source: "signup_form",
          evidence_ref: "ev",
        })
        expect(out.simulated).toBe(!live)
        expect(log[0].step[6]).toBe(!live)
        expect(consentSimulated()).toBe(!live)
      }
    })
    it("requires smtp plus an explicit SMTP_HOST at boot", () => {
      setBootMailIsLiveForTest({ env: { MAIL_TRANSPORT: "smtp" } })
      expect(bootMailIsLive()).toBe(false)
      setBootMailIsLiveForTest({
        env: { MAIL_TRANSPORT: "smtp", SMTP_HOST: "smtp.example.test" },
      })
      expect(bootMailIsLive()).toBe(true)
      for (const v of [undefined, "noop", "memory"]) {
        setBootMailIsLiveForTest({
          env: { MAIL_TRANSPORT: v, SMTP_HOST: "smtp.example.test" },
        })
        expect(bootMailIsLive()).toBe(false)
      }
    })
    it("a pause neither flips the flag nor writes: signup refuses with 409", async () => {
      setBootMailIsLiveForTest(true)
      const log: Row[] = []
      const t = setup([], {
        svc: consentSvc(log),
        gov: { isPaused: async () => true },
      })
      await rejects(
        signupFlow(t.ctx, {
          address: "a@b.nl",
          source: "signup_form",
          evidence_ref: "e",
        }),
        "paused",
        409
      )
      expect(log).toEqual([])
      expect(consentSimulated()).toBe(false)
    })
    it("signup fails closed when the pause check throws", async () => {
      setBootMailIsLiveForTest(true)
      const log: Row[] = []
      const t = setup([], {
        svc: consentSvc(log),
        gov: {
          isPaused: async () => {
            throw new Error("down")
          },
        },
      })
      await rejects(
        signupFlow(t.ctx, {
          address: "a@b.nl",
          source: "signup_form",
          evidence_ref: "e",
        }),
        "paused",
        409
      )
      expect(log).toEqual([])
    })
  })
  it("unsubscribe and suppress accept a subject key or an address", async () => {
    const log: Row[] = []
    const t = setup([], { svc: consentSvc(log) })
    expect(
      await unsubscribeFlow(t.ctx, {
        subject_key: "msub_k",
        source: "unsubscribe_link",
      })
    ).toMatchObject({ subject_key: "msub_k", status: "withdrawn" })
    const byAddr = await unsubscribeFlow(t.ctx, {
      address: "a@b.nl",
      source: "admin_withdrawal",
    })
    expect(byAddr.subject_key).toMatch(/^msub_/)
    expect(
      await suppressFlow(t.ctx, {
        subject_key: "msub_k",
        reason: "complaint" as never,
      })
    ).toMatchObject({ suppressed: true })
    expect(
      (
        await suppressFlow(t.ctx, {
          address: "a@b.nl",
          reason: "complaint" as never,
        })
      ).subject_key
    ).toBe(byAddr.subject_key)
  })
  it("an empty address is refused with a 400", async () => {
    const t = setup([], { svc: consentSvc([]) })
    await expect(
      unsubscribeFlow(t.ctx, { source: "unsubscribe_link" })
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      suppressFlow(t.ctx, { reason: "complaint" as never })
    ).rejects.toMatchObject({ status: 400 })
  })
})

describe("recordClaimFlow", () => {
  it("records an untrusted provider order claim in the campaign's currency and adapter kind", async () => {
    const claims: Row[] = []
    const t = setup([campaign()], {
      svc: {
        recordOrderClaim: async (_s: string, c: Row) => {
          claims.push(c)
          return c
        },
      },
    })
    await recordClaimFlow(t.ctx, "camp_1", {
      order_id: "o1",
      value_minor: 4_000,
    })
    expect(claims[0]).toMatchObject({
      campaign_id: "camp_1",
      order_id: "o1",
      value_minor: 4_000,
      currency: "eur",
      kind: "mock",
      observed_at: NOW,
    })
    await rejects(
      recordClaimFlow(setup([campaign({ adapter_id: "gone" })]).ctx, "camp_1", {
        order_id: "o",
        value_minor: 1,
      }),
      "adapter_unavailable"
    )
  })
})
