import { isChannelError } from "../errors"
import {
  CAPABILITIES,
  GOVERNED_ACTION_BY_CAPABILITY,
  type CampaignSpec,
  type FeedUpload,
  type GovernedCall,
  type GovernedCapability,
  type MarketingChannelAdapter,
} from "../types"
import type { Authorization } from "../../ops/governance-port"

/**
 * Shared contract suite (commerce-operations.md 8.1). Every adapter, mock now
 * and live later, must pass it. Run it from a `*.unit.spec.ts` file with
 * `runAdapterContract(name, factory)`.
 */

export const STORE = "acstore_test"

export const ALLOW: Authorization = {
  decision: "allow",
  policy_version: "test-v1",
}

export function spec(overrides: Partial<CampaignSpec> = {}): CampaignSpec {
  return {
    campaign_id: "cmp_1",
    store_id: STORE,
    market: "nl",
    name: "Synthetic spring test",
    budget: { daily_minor: 1000, currency: "eur" },
    idempotency_key: "camp:cmp_1:v1",
    ...overrides,
  }
}

export function feed(overrides: Partial<FeedUpload> = {}): FeedUpload {
  return {
    feed_id: "feed_1",
    store_id: STORE,
    market: "nl",
    idempotency_key: "feed:feed_1:v1",
    items: [
      {
        variant_id: "var_1",
        title: "Synthetic lamp",
        price_minor: 2499,
        currency: "eur",
        url: "https://shop.example/p/lamp",
      },
    ],
    ...overrides,
  }
}

export function gov(
  capability: GovernedCapability,
  args: {
    resource_id: string
    idempotency_key: string
    amount_minor?: number
    currency?: string
    store_id?: string
    effect_mode?: "live" | "simulation"
    authorization?: Authorization
    action?: string
  }
): GovernedCall {
  return {
    authorization: args.authorization ?? ALLOW,
    request: {
      actor: { type: "system", id: "test" },
      action: args.action ?? GOVERNED_ACTION_BY_CAPABILITY[capability],
      effect_mode: args.effect_mode ?? "simulation",
      store_id: args.store_id ?? STORE,
      market: "nl",
      resource: { type: "campaign", id: args.resource_id },
      amount_minor: args.amount_minor,
      currency: args.currency,
      params: {},
      idempotency_key: args.idempotency_key,
    },
  }
}

export function createGov(
  s: CampaignSpec,
  extra: Parameters<typeof gov>[1] | object = {}
): GovernedCall {
  return gov("create_campaign", {
    resource_id: s.campaign_id,
    idempotency_key: s.idempotency_key,
    amount_minor: s.budget.daily_minor,
    currency: s.budget.currency,
    ...extra,
  })
}

export async function expectChannelError(
  p: Promise<unknown>,
  code: string,
  outcome: string
): Promise<void> {
  let caught: unknown
  try {
    await p
  } catch (e) {
    caught = e
  }
  expect(isChannelError(caught)).toBe(true)
  expect(caught).toMatchObject({ code, outcome })
}

const RANGE = { from: "2026-12-01", to: "2026-12-02" }
const REF = { external_campaign_ref: "none" }

export function runAdapterContract(
  name: string,
  factory: () => MarketingChannelAdapter
): void {
  describe(`adapter contract: ${name}`, () => {
    it("declares every capability as a boolean and an id, channel and kind", () => {
      const a = factory()
      expect(a.id).toMatch(/^[a-z0-9_]+$/)
      expect(Object.keys(a.capabilities).sort()).toEqual(
        [...CAPABILITIES].sort()
      )
      for (const c of CAPABILITIES) {
        expect(typeof a.capabilities[c]).toBe("boolean")
      }
      expect(["live", "mock"]).toContain(a.kind)
    })

    it("throws capability_unsupported (definitely_not_sent) for every undeclared capability", async () => {
      const a = factory()
      const s = spec()
      const calls: Record<string, () => Promise<unknown>> = {
        create_campaign: () => a.createCampaign(s, createGov(s)),
        update_budget: () =>
          a.updateBudget(
            {
              ...REF,
              campaign_id: s.campaign_id,
              idempotency_key: s.idempotency_key,
            },
            s.budget,
            createGov(s)
          ),
        pause: () => a.pause(REF),
        resume: () =>
          a.resume(
            {
              ...REF,
              campaign_id: s.campaign_id,
              idempotency_key: s.idempotency_key,
            },
            createGov(s)
          ),
        get_status: () => a.getStatus(REF),
        get_spend: () => a.getSpend(REF, RANGE),
        get_conversions: () => a.getConversions(REF, RANGE),
        upload_feed: () =>
          a.uploadFeed(
            feed(),
            gov("upload_feed", {
              resource_id: "feed_1",
              idempotency_key: "feed:feed_1:v1",
            })
          ),
      }
      for (const c of CAPABILITIES) {
        if (!a.capabilities[c]) {
          await expectChannelError(
            calls[c](),
            "capability_unsupported",
            "definitely_not_sent"
          )
        }
      }
      if (!a.capabilities.get_status) {
        await expectChannelError(
          a.findCampaign({ idempotency_key: "x" }),
          "capability_unsupported",
          "definitely_not_sent"
        )
      }
    })

    const denials: [string, Authorization, string][] = [
      [
        "deny",
        { decision: "deny", policy_version: "p", reasons: ["level_0"] },
        "governance_denied",
      ],
      [
        "require_approval",
        {
          decision: "require_approval",
          policy_version: "p",
          reasons: ["level_3"],
          approval_request_id: "apr_1",
        },
        "approval_required",
      ],
    ]

    it.each(denials)(
      "refuses a %s authorisation before anything is sent",
      async (_label, authorization, code) => {
        const a = factory()
        if (a.capabilities.create_campaign) {
          const s = spec()
          await expectChannelError(
            a.createCampaign(s, createGov(s, { authorization })),
            code,
            "definitely_not_sent"
          )
          if (a.capabilities.get_status) {
            expect(
              await a.findCampaign({ idempotency_key: s.idempotency_key })
            ).toBeNull()
          }
        }
        if (a.capabilities.upload_feed) {
          await expectChannelError(
            a.uploadFeed(
              feed(),
              gov("upload_feed", {
                resource_id: "feed_1",
                idempotency_key: "feed:feed_1:v1",
                authorization,
              })
            ),
            code,
            "definitely_not_sent"
          )
        }
      }
    )

    it("refuses an allow that was given for a different call", async () => {
      const a = factory()
      if (a.capabilities.create_campaign) {
        const s = spec()
        const wrong: object[] = [
          { action: "campaign.draft" },
          { idempotency_key: "camp:other:v1" },
          { idempotency_key: `${s.idempotency_key}:attempt:0` },
          { resource_id: "cmp_other" },
          { store_id: "acstore_other" },
          { amount_minor: s.budget.daily_minor - 1 },
          { amount_minor: undefined },
          { currency: "usd" },
          { effect_mode: a.kind === "mock" ? "live" : "simulation" },
        ]
        for (const w of wrong) {
          await expectChannelError(
            a.createCampaign(s, createGov(s, w)),
            "authorization_mismatch",
            "definitely_not_sent"
          )
        }
        if (a.capabilities.get_status) {
          expect(
            await a.findCampaign({ idempotency_key: s.idempotency_key })
          ).toBeNull()
        }
      }
      if (a.capabilities.upload_feed) {
        await expectChannelError(
          a.uploadFeed(
            feed(),
            gov("upload_feed", {
              resource_id: "feed_1",
              idempotency_key: "feed:feed_1:v1",
              action: "campaign.activate",
            })
          ),
          "authorization_mismatch",
          "definitely_not_sent"
        )
      }
    })

    it("rejects invalid requests as definitely_not_sent", async () => {
      const a = factory()
      if (a.capabilities.create_campaign) {
        const s = spec({ budget: { daily_minor: 1.5, currency: "eur" } })
        await expectChannelError(
          a.createCampaign(s, createGov(s)),
          "invalid_request",
          "definitely_not_sent"
        )
      }
      if (a.capabilities.upload_feed) {
        const f = feed({
          items: [
            {
              variant_id: "v",
              title: "t",
              price_minor: 1,
              currency: "eur",
              url: "http://insecure.example/p",
            },
          ],
        })
        await expectChannelError(
          a.uploadFeed(
            f,
            gov("upload_feed", {
              resource_id: "feed_1",
              idempotency_key: "feed:feed_1:v1",
            })
          ),
          "invalid_request",
          "definitely_not_sent"
        )
      }
    })

    it("creates at most one campaign per idempotency key and stamps its kind", async () => {
      const a = factory()
      if (!a.capabilities.create_campaign) {
        return
      }
      const s = spec()
      const first = await a.createCampaign(s, createGov(s))
      const second = await a.createCampaign(
        s,
        createGov(s, { idempotency_key: `${s.idempotency_key}:attempt:2` })
      )
      expect(first.kind).toBe(a.kind)
      expect(first.deduplicated).toBe(false)
      expect(second).toEqual({ ...first, deduplicated: true })
      if (a.capabilities.get_status) {
        const found = await a.findCampaign({
          idempotency_key: s.idempotency_key,
        })
        expect(found?.external_campaign_ref).toBe(first.external_campaign_ref)
        expect(found?.kind).toBe(a.kind)
      }
    })

    it("uploads a feed once per idempotency key", async () => {
      const a = factory()
      if (!a.capabilities.upload_feed) {
        return
      }
      const g = gov("upload_feed", {
        resource_id: "feed_1",
        idempotency_key: "feed:feed_1:v1",
      })
      const first = await a.uploadFeed(feed(), g)
      const second = await a.uploadFeed(feed(), g)
      expect(first).toMatchObject({
        accepted_items: 1,
        rejected_items: 0,
        deduplicated: false,
        kind: a.kind,
      })
      expect(second).toMatchObject({ accepted_items: 1, deduplicated: true })
    })

    it("answers not_found for unknown campaigns on reads it supports", async () => {
      const a = factory()
      if (a.capabilities.get_status) {
        await expectChannelError(a.getStatus(REF), "not_found", "rejected")
      }
      if (a.capabilities.pause) {
        await expectChannelError(a.pause(REF), "not_found", "rejected")
      }
    })
  })
}
