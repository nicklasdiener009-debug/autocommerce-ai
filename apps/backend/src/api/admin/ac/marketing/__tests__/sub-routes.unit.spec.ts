const flows = {
  stepCampaign: jest.fn(),
  setAudienceFlow: jest.fn(),
  recordClaimFlow: jest.fn(),
  reconcileFlow: jest.fn(),
  confirmFlow: jest.fn(),
  suppressFlow: jest.fn(),
  unsubscribeFlow: jest.fn(),
  attributionFlow: jest.fn(),
  createCreativeFlow: jest.fn(),
  createPlanFlow: jest.fn(),
  experimentFlow: jest.fn(),
  recommendationsFlow: jest.fn(),
}
jest.mock("../../../../../workflows/marketing-ops/flows", () => ({
  stepCampaign: (...a: unknown[]) => flows.stepCampaign(...a),
  setAudienceFlow: (...a: unknown[]) => flows.setAudienceFlow(...a),
  recordClaimFlow: (...a: unknown[]) => flows.recordClaimFlow(...a),
  reconcileFlow: (...a: unknown[]) => flows.reconcileFlow(...a),
  confirmFlow: (...a: unknown[]) => flows.confirmFlow(...a),
  suppressFlow: (...a: unknown[]) => flows.suppressFlow(...a),
  unsubscribeFlow: (...a: unknown[]) => flows.unsubscribeFlow(...a),
  attributionFlow: (...a: unknown[]) => flows.attributionFlow(...a),
  createCreativeFlow: (...a: unknown[]) => flows.createCreativeFlow(...a),
  createPlanFlow: (...a: unknown[]) => flows.createPlanFlow(...a),
  experimentFlow: (...a: unknown[]) => flows.experimentFlow(...a),
  recommendationsFlow: (...a: unknown[]) => flows.recommendationsFlow(...a),
}))
jest.mock("../../../../../workflows/marketing-ops/sources", () => ({
  resolveClock: () => ({ now: () => new Date("2026-12-12T10:00:00Z") }),
}))

import { MarketingOpsError } from "../../../../../modules/marketing-ops"
import {
  adminReconcileBody,
  attributionQuery,
  audienceBody,
  campaignBody,
  claimBody,
  confirmBody,
  consentStatusBody,
  creativeBody,
  experimentBody,
  planBody,
  plansQuery,
  campaignsQuery,
  signupBody,
  suppressBody,
  unsubscribeBody,
  pathId,
  parse,
  run,
} from "../shared"
import { POST as submit } from "../campaigns/[id]/submit/route"
import { POST as review } from "../campaigns/[id]/review/route"
import { POST as schedule } from "../campaigns/[id]/schedule/route"
import { POST as cancel } from "../campaigns/[id]/cancel/route"
import { POST as audience } from "../campaigns/[id]/audience/route"
import { POST as claims } from "../campaigns/[id]/claims/route"
import { POST as reconcile } from "../campaigns/[id]/reconcile/route"
import { GET as getCampaign } from "../campaigns/[id]/route"
import { POST as confirm } from "../consent/confirm/route"
import { POST as unsubscribe } from "../consent/unsubscribe/route"
import { POST as suppress } from "../suppressions/route"
import { GET as attribution } from "../attribution/route"
import { POST as createCreative } from "../creatives/route"
import { POST as approveCreative } from "../creatives/[id]/approve/route"
import { POST as rejectCreative } from "../creatives/[id]/reject/route"
import { GET as listPlans, POST as createPlan } from "../plans/route"
import { GET as getPlan } from "../plans/[id]/route"
import { POST as approvePlan } from "../plans/[id]/approve/route"
import { POST as retirePlan } from "../plans/[id]/retire/route"
import { POST as experiment } from "../plans/[id]/experiments/route"
import {
  GET as recGet,
  POST as recPost,
} from "../plans/[id]/recommendations/route"

const ops = {
  getCampaign: jest.fn(),
  campaignHistory: jest.fn(),
  listPlans: jest.fn(),
  getPlan: jest.fn(),
  creativesOfPlan: jest.fn(),
  listProposals: jest.fn(),
  decidePlan: jest.fn(),
  decideCreative: jest.fn(),
}
const users = { listUsers: jest.fn() }
const channels = { listSalesChannels: jest.fn() }
const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const NONE = Symbol("none")
const req = (
  over: Record<string, unknown> = {},
  header: string | symbol = "store_1"
) =>
  ({
    params: { id: "x_1" },
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    get: (h: string) =>
      h === "x-ac-store-id" && header !== NONE ? (header as string) : undefined,
    scope: {
      resolve: (k: string) =>
        ({ user: users, sales_channel: channels, marketing_ops: ops })[k],
    },
    ...over,
  }) as any
const apiKey = { actor_type: "api-key", actor_id: "apk_1" }
const subject = "msub_" + "a".repeat(64)

beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
  channels.listSalesChannels.mockResolvedValue([{ id: "store_1" }])
})

describe("run() wrapper", () => {
  it("answers 400/404/403 before the flow runs; 5xx-looking errors propagate", async () => {
    const fn = jest.fn().mockResolvedValue({ ok: 1 })
    let r = res()
    await run(req({}, NONE), r, {}, fn)
    expect(r.statusCode).toBe(400)
    channels.listSalesChannels.mockResolvedValueOnce([])
    r = res()
    await run(req(), r, {}, fn)
    expect(r.statusCode).toBe(404)
    r = res()
    await run(req({ auth_context: apiKey }), r, { user: true }, fn)
    expect(r.statusCode).toBe(403)
    expect(fn).not.toHaveBeenCalled()
    await expect(
      run(req(), res(), {}, async () => {
        throw new Error("boom")
      })
    ).rejects.toThrow("boom")
  })

  it("hands the flow the store, the actor and the injected clock", async () => {
    const fn = jest.fn().mockResolvedValue({ ok: 1 })
    const r = res()
    await run(req(), r, { status: 201 }, fn)
    expect(r.statusCode).toBe(201)
    expect(fn.mock.calls[0][0]).toMatchObject({
      store_id: "store_1",
      actor: { type: "admin", id: "user_1" },
    })
    expect(fn.mock.calls[0][0].now.toISOString()).toBe(
      "2026-12-12T10:00:00.000Z"
    )
  })

  it("a MarketingOpsError keeps its status and only the approval id as extra", async () => {
    const e: any = new MarketingOpsError(
      "approval_required",
      403,
      "needs approval"
    )
    e.authorization = {
      decision: "require_approval",
      approval_request_id: "apr_1",
      secret: "x",
    }
    const r = res()
    await run(req(), r, {}, async () => {
      throw e
    })
    expect(r.statusCode).toBe(403)
    expect(r.body).toEqual({
      code: "approval_required",
      message: "needs approval",
      approval_request_id: "apr_1",
    })
  })

  it("parse and pathId basics", () => {
    const r = res()
    expect(pathId(req({ params: { id: "a b" } }), r)).toBeUndefined()
    expect(r.statusCode).toBe(404)
    expect(pathId(req({ params: {} }), res())).toBeUndefined()
    const r2 = res()
    expect(parse(audienceBody, undefined, r2)).toBeUndefined()
    expect(r2.statusCode).toBe(400)
  })
})

describe("schemas", () => {
  const ok = { idempotency_key: "idem-key-1" }
  it("plan: 1..4 known channels, markets, CAC not negative or fractional", () => {
    const b = {
      link_id: "l",
      market: "nl",
      objective: "sales",
      channels: ["email"],
      ...ok,
    }
    expect(planBody.safeParse(b).success).toBe(true)
    for (const bad of [
      { ...b, channels: [] },
      { ...b, channels: Array(5).fill("email") },
      { ...b, target_cac_minor: -1 },
      { ...b, target_cac_minor: 1.5 },
      { ...b, idempotency_key: "short" },
      { ...b, x: 1 },
    ])
      expect(planBody.safeParse(bad).success).toBe(false)
    expect(planBody.safeParse({ ...b, market: "xx" }).success).toBe(false)
  })

  it("campaign: needs a creative, a day format, a lower-case currency", () => {
    const b = {
      plan_id: "p",
      channel: "email",
      name: "n",
      daily_minor: 100,
      currency: "eur",
      start_day: "2026-12-20",
      end_day: "2026-12-30",
      creative_ids: ["c"],
      ...ok,
    }
    for (const bad of [
      { ...b, creative_ids: [] },
      { ...b, creative_ids: Array(11).fill("c") },
      { ...b, currency: "EUR" },
      { ...b, start_day: "20-12-2026" },
      { ...b, daily_minor: -1 },
      { ...b, daily_minor: 1.5 },
      { ...b, name: "  " },
    ])
      expect(campaignBody.safeParse(bad).success).toBe(false)
  })

  it("audience, claims, consent and suppression inputs", () => {
    expect(audienceBody.safeParse({ subject_keys: [subject] }).success).toBe(
      true
    )
    for (const subject_keys of [
      [],
      ["plain@example.com"],
      [subject.toUpperCase()],
      Array(10001).fill(subject),
    ])
      expect(audienceBody.safeParse({ subject_keys }).success).toBe(false)
    expect(claimBody.safeParse({ order_id: "o", value_minor: 0 }).success).toBe(
      true
    )
    for (const value_minor of [-1, 1.5, 2 ** 31])
      expect(claimBody.safeParse({ order_id: "o", value_minor }).success).toBe(
        false
      )
    expect(
      confirmBody.safeParse({ subject_key: subject, token: "t".repeat(15) })
        .success
    ).toBe(false)
    expect(
      confirmBody.safeParse({ subject_key: subject, token: "t".repeat(16) })
        .success
    ).toBe(true)
    // exactly one of subject_key / address
    for (const [schema, extra] of [
      [unsubscribeBody, { source: "unsubscribe_link" }],
      [suppressBody, { reason: "admin" }],
    ] as const) {
      const r = (s: object) => schema.safeParse({ ...extra, ...s }).success
      expect(r({})).toBe(false)
      expect(r({ subject_key: subject })).toBe(true)
      expect(r({ address: "a@example.nl" })).toBe(true)
      expect(r({ subject_key: subject, address: "a@example.nl" })).toBe(false)
    }
    expect(
      unsubscribeBody.safeParse({ subject_key: subject, source: "bounce" })
        .success
    ).toBe(false)
    expect(
      signupBody.safeParse({
        address: "a@b",
        source: "s",
        evidence_ref: "has space",
      }).success
    ).toBe(false)
    expect(consentStatusBody.safeParse({ subject_keys: [] }).success).toBe(
      false
    )
  })

  it("admin reconcile only to active or failed with an evidence ref; experiments need 2..4 arms", () => {
    expect(
      adminReconcileBody.safeParse({ state: "active", evidence_ref: "doc/1" })
        .success
    ).toBe(true)
    for (const b of [
      { state: "paused", evidence_ref: "x" },
      { state: "active", evidence_ref: "" },
      { state: "active", evidence_ref: "a b" },
      { state: "active" },
    ])
      expect(adminReconcileBody.safeParse(b).success).toBe(false)
    const arm = { creative_id: "c", split_bp: 5000 }
    for (const arms of [[arm], Array(5).fill(arm)])
      expect(
        experimentBody.safeParse({
          hypothesis_code: "price_test",
          metric: "verified_paid_orders",
          arms,
          max_days: 7,
        }).success
      ).toBe(false)
    expect(
      experimentBody.safeParse({
        hypothesis_code: "price_test",
        metric: "verified_paid_orders",
        arms: [arm, arm],
        max_days: 7,
      }).success
    ).toBe(true)
    expect(
      experimentBody.safeParse({
        hypothesis_code: "Bad",
        metric: "verified_paid_orders",
        arms: [arm, arm],
        max_days: 7,
      }).success
    ).toBe(false)
  })

  it("list queries: status enums and bounded paging", () => {
    expect(plansQuery.safeParse({ status: "draft" }).success).toBe(true)
    expect(plansQuery.safeParse({ status: "live" }).success).toBe(false)
    expect(plansQuery.safeParse({ limit: "101" }).success).toBe(false)
    expect(campaignsQuery.safeParse({ status: "nope" }).success).toBe(false)
    expect(attributionQuery.safeParse({ plan_id: "a b" }).success).toBe(false)
    expect(
      creativeBody.safeParse({
        plan_id: "p",
        channel: "email",
        locale: "fr-FR",
        headline: "h",
        body: "b",
      }).success
    ).toBe(false)
    expect(
      creativeBody.safeParse({
        plan_id: "p",
        channel: "email",
        locale: "nl-NL",
        headline: " ",
        body: "b",
      }).success
    ).toBe(false)
  })
})

describe("campaign steps: who may do what", () => {
  const steps: [string, any, string, boolean][] = [
    ["submit", submit, "submit", false],
    ["schedule", schedule, "schedule", false],
    ["cancel", cancel, "cancel", false],
    ["review", review, "review", true],
  ]
  it.each(steps)(
    "%s calls stepCampaign with its own verb",
    async (_n, route, verb) => {
      flows.stepCampaign.mockResolvedValue({ id: "x_1", state: verb })
      const r = res()
      await route(req(), r)
      expect(flows.stepCampaign.mock.calls[0].slice(1)).toEqual(["x_1", verb])
      expect(r.body).toEqual({ campaign: { id: "x_1", state: verb } })
    }
  )

  it("review is an admin user's decision; the other steps accept an API key", async () => {
    let r = res()
    await review(req({ auth_context: apiKey }), r)
    expect(r.statusCode).toBe(403)
    expect(flows.stepCampaign).not.toHaveBeenCalled()
    flows.stepCampaign.mockResolvedValue({})
    for (const route of [submit, schedule, cancel]) {
      r = res()
      await route(req({ auth_context: apiKey }), r)
      expect(r.statusCode).toBe(200)
    }
  })

  it.each(steps)(
    "%s: bad id 404, body must be empty, state refusal keeps its status",
    async (_n, route) => {
      let r = res()
      await route(req({ params: { id: "a b" } }), r)
      expect(r.statusCode).toBe(404)
      r = res()
      await route(req({ body: { force: true } }), r)
      expect(r.statusCode).toBe(400)
      flows.stepCampaign.mockRejectedValue(
        new MarketingOpsError("invalid_transition", 409, "no")
      )
      r = res()
      await route(req(), r)
      expect(r.statusCode).toBe(409)
    }
  )

  it("reconcile, claims and audience each call their flow with the campaign id", async () => {
    flows.reconcileFlow.mockResolvedValue({ id: "x_1" })
    let r = res()
    await reconcile(req(), r)
    expect(flows.reconcileFlow.mock.calls[0][1]).toBe("x_1")
    expect(r.body).toEqual({ campaign: { id: "x_1" } })
    flows.recordClaimFlow.mockResolvedValue({ claim: 1 })
    r = res()
    await claims(req({ body: { order_id: "o_1", value_minor: 500 } }), r)
    expect(r.statusCode).toBe(201)
    expect(flows.recordClaimFlow.mock.calls[0].slice(1)).toEqual([
      "x_1",
      { order_id: "o_1", value_minor: 500 },
    ])
    r = res()
    await claims(req({ body: { order_id: "o_1", value_minor: -5 } }), r)
    expect(r.statusCode).toBe(400)
  })

  it("audience never returns the eligible list, only the rest of the summary", async () => {
    flows.setAudienceFlow.mockResolvedValue({
      id: "x_1",
      audience: { eligible: ["msub_secret"], count: 1, suppressed: 0 },
    })
    const r = res()
    await audience(req({ body: { subject_keys: [subject] } }), r)
    expect(r.body).toEqual({
      campaign_id: "x_1",
      audience: { count: 1, suppressed: 0 },
    })
    flows.setAudienceFlow.mockResolvedValue({ id: "x_1" })
    const r2 = res()
    await audience(req({ body: { subject_keys: [subject] } }), r2)
    expect(r2.body).toEqual({ campaign_id: "x_1", audience: {} })
  })

  it("get: labels simulated campaigns and adds the history", async () => {
    ops.getCampaign.mockResolvedValueOnce({ id: "x_1", kind: "simulation" })
    ops.getCampaign.mockResolvedValueOnce({ id: "x_1", kind: "live" })
    ops.campaignHistory.mockResolvedValue([{ e: 1 }])
    let r = res()
    await getCampaign(req(), r)
    expect(r.body).toEqual({
      campaign: { id: "x_1", kind: "simulation" },
      label: "SIMULATED",
      events: [{ e: 1 }],
    })
    r = res()
    await getCampaign(req(), r)
    expect(r.body.label).toBeNull()
    ops.getCampaign.mockRejectedValueOnce(
      new MarketingOpsError("campaign_not_found", 404, "no")
    )
    r = res()
    await getCampaign(req(), r)
    expect(r.statusCode).toBe(404)
  })
})

describe("consent and suppression", () => {
  it("confirm is a signed-in admin's act (SEC-W2-02): API key gets 403 and no token is checked", async () => {
    const body = { subject_key: subject, token: "t".repeat(20) }
    let r = res()
    await confirm(req({ body, auth_context: apiKey }), r)
    expect(r.statusCode).toBe(403)
    expect(flows.confirmFlow).not.toHaveBeenCalled()
    flows.confirmFlow.mockResolvedValue({ confirmed: true })
    r = res()
    await confirm(req({ body }), r)
    expect(r.body).toEqual({ confirmed: true })
    expect(flows.confirmFlow.mock.calls[0][1]).toEqual(body)
  })

  it("unsubscribe and suppress work for any actor (stopping is always allowed), exactly one identifier", async () => {
    flows.unsubscribeFlow.mockResolvedValue({ done: 1 })
    flows.suppressFlow.mockResolvedValue({ done: 2 })
    let r = res()
    await unsubscribe(
      req({
        auth_context: apiKey,
        body: { address: "a@example.nl", source: "unsubscribe_link" },
      }),
      r
    )
    expect(r.statusCode).toBe(200)
    r = res()
    await unsubscribe(req({ body: { source: "unsubscribe_link" } }), r)
    expect(r.statusCode).toBe(400)
    r = res()
    await suppress(
      req({
        auth_context: apiKey,
        body: { subject_key: subject, reason: "complaint" },
      }),
      r
    )
    expect(r.statusCode).toBe(201)
    r = res()
    await suppress(
      req({
        body: {
          subject_key: subject,
          address: "a@example.nl",
          reason: "complaint",
        },
      }),
      r
    )
    expect(r.statusCode).toBe(400)
    r = res()
    await suppress(
      req({ body: { subject_key: subject, reason: "because" } }),
      r
    )
    expect(r.statusCode).toBe(400)
  })
})

describe("plans, creatives, attribution", () => {
  it("attribution: validates plan_id before the store lookup, then passes it", async () => {
    let r = res()
    await attribution(req({ query: { plan_id: "a b" } }), r)
    expect(r.statusCode).toBe(400)
    expect(channels.listSalesChannels).not.toHaveBeenCalled()
    flows.attributionFlow.mockResolvedValue({ paid: 1 })
    r = res()
    await attribution(req({ query: { plan_id: "plan_1" } }), r)
    expect(flows.attributionFlow.mock.calls[0][1]).toEqual({
      plan_id: "plan_1",
    })
    expect(r.body).toEqual({ attribution: { paid: 1 } })
  })

  it("plan list splits paging; create answers 201 with the created flag", async () => {
    ops.listPlans.mockResolvedValue({ plans: [], count: 0 })
    let r = res()
    await listPlans(req({ query: { status: "approved", limit: "10" } }), r)
    expect(ops.listPlans).toHaveBeenCalledWith(
      "store_1",
      { status: "approved" },
      { limit: 10, offset: 0 }
    )
    r = res()
    await listPlans(req({}, NONE), r)
    expect(r.statusCode).toBe(400)
    flows.createPlanFlow.mockResolvedValue({
      plan: { id: "p" },
      created: false,
      internal: 1,
    })
    r = res()
    await createPlan(
      req({
        body: {
          link_id: "l",
          market: "nl",
          objective: "sales",
          channels: ["email"],
          idempotency_key: "idem-key-1",
        },
      }),
      r
    )
    expect(r.statusCode).toBe(201)
    expect(r.body).toEqual({ plan: { id: "p" }, created: false })
    r = res()
    await createPlan(req({ body: {} }), r)
    expect(r.statusCode).toBe(400)
  })

  it("plan detail combines plan, creatives and proposals of this store only", async () => {
    ops.getPlan.mockResolvedValue({ id: "x_1" })
    ops.creativesOfPlan.mockResolvedValue([{ c: 1 }])
    ops.listProposals.mockResolvedValue([{ p: 1 }])
    const r = res()
    await getPlan(req(), r)
    expect(r.body).toEqual({
      plan: { id: "x_1" },
      creatives: [{ c: 1 }],
      proposals: [{ p: 1 }],
    })
    expect(ops.creativesOfPlan).toHaveBeenCalledWith("store_1", "x_1")
  })

  it("plan and creative decisions are admin-user only and record the verified user", async () => {
    const decisions: [any, jest.Mock, string][] = [
      [approvePlan, ops.decidePlan, "approved"],
      [retirePlan, ops.decidePlan, "retired"],
      [approveCreative, ops.decideCreative, "approved"],
      [rejectCreative, ops.decideCreative, "rejected"],
    ]
    for (const [route, fn, verdict] of decisions) {
      let r = res()
      await route(req({ auth_context: apiKey }), r)
      expect(r.statusCode).toBe(403)
      expect(fn).not.toHaveBeenCalled()
      fn.mockResolvedValue({ id: "x_1", verdict })
      r = res()
      await route(req(), r)
      expect(fn).toHaveBeenCalledWith("store_1", "x_1", verdict, "user_1")
      r = res()
      await route(req({ body: { note: "x" } }), r)
      expect(r.statusCode).toBe(400)
      jest.clearAllMocks()
      users.listUsers.mockResolvedValue([{ id: "user_1" }])
      channels.listSalesChannels.mockResolvedValue([{ id: "store_1" }])
    }
  })

  it("creative create and experiments are 201; recommendations GET computes, POST stores", async () => {
    flows.createCreativeFlow.mockResolvedValue({ id: "cr" })
    const r = res()
    await createCreative(
      req({
        body: {
          plan_id: "p",
          channel: "email",
          locale: "nl-NL",
          headline: "h",
          body: "b",
        },
      }),
      r
    )
    expect(r.statusCode).toBe(201)
    expect(r.body).toEqual({ creative: { id: "cr" } })
    flows.recommendationsFlow.mockResolvedValue({ proposals: [] })
    await recGet(req(), res())
    expect(flows.recommendationsFlow.mock.calls[0].slice(1)).toEqual([
      "x_1",
      false,
    ])
    let r2 = res()
    await recPost(req(), r2)
    expect(r2.statusCode).toBe(201)
    expect(flows.recommendationsFlow.mock.calls[1].slice(1)).toEqual([
      "x_1",
      true,
    ])
    r2 = res()
    await recPost(req({ body: { x: 1 } }), r2)
    expect(r2.statusCode).toBe(400)
    flows.experimentFlow.mockResolvedValue({ id: "prop" })
    r2 = res()
    await experiment(req({ body: { hypothesis_code: "x" } }), r2)
    expect(r2.statusCode).toBe(400)
  })
})
