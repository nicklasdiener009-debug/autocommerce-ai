import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { Migration20261211182726 } from "../migrations/Migration20261211182726"
import { Migration20261211225710 } from "../migrations/Migration20261211225710"
import { Migration20261212140000 } from "../migrations/Migration20261212140000"
import PricingAlertAck from "../models/alert-ack"
import CompetitorObservation from "../models/competitor-observation"
import PricingCostProfile from "../models/cost-profile"
import PriceExperiment from "../models/price-experiment"
import PriceHistory from "../models/price-history"
import PriceProposal from "../models/price-proposal"
import PricingAlert from "../models/pricing-alert"
import { REMOVED_WRITERS, type NewProposal } from "../service"
import type PricingModuleService from "../service"

jest.setTimeout(120000)

const T = new Date("2026-12-11T12:00:00.000Z")
const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number; message: string }
  }
  throw new Error("did not throw")
}

const proposal = (over: Partial<NewProposal> = {}): NewProposal => ({
  store_id: "acstore_a",
  variant_id: "variant_1",
  region_id: null,
  currency: "eur",
  market: "nl",
  current_minor: 2500,
  proposed_minor: 2700,
  source: "admin",
  reason_code: "test",
  preview: { risk: "medium" } as any,
  inputs: { fixture: true } as any,
  cost_observed_at: T,
  rollback_of_history_id: null,
  idempotency_key: `idem_${Math.random().toString(36).slice(2)}`,
  created_by: "user_1",
  ...over,
})

const DESIGN = {
  hypothesis: "A slightly higher price keeps conversion and lifts margin.",
  target_population: "all_visitors" as const,
  period: {
    starts_at: "2027-01-10T00:00:00Z",
    ends_at: "2027-02-10T00:00:00Z",
  },
  guardrails: { min_margin_bp: 2000, max_arm_deviation_bp: 1000 },
  min_evidence: { min_orders_per_arm: 100, min_days: 14 },
  stopping_conditions: ["margin_below_guardrail", "period_end"] as (
    "margin_below_guardrail" | "period_end"
  )[],
  outcome_analysis: "two_proportion_z" as const,
}

moduleIntegrationTestRunner<PricingModuleService>({
  moduleName: "ac_pricing",
  resolve: "./src/modules/pricing",
  moduleModels: [
    PriceProposal,
    PriceHistory,
    PricingAlert,
    PricingAlertAck,
    CompetitorObservation,
    PriceExperiment,
    PricingCostProfile,
  ],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)

    beforeEach(async () => {
      // The runner creates the tables from the models; the raw SQL parts of
      // the migration (chain index, insert-only triggers) are applied here.
      for (const M of [
        Migration20261211182726,
        Migration20261211225710,
        Migration20261212140000,
      ]) {
        const m = new M({} as never, {} as never)
        await m.up()
        for (const q of (m.getQueries() as unknown as string[]).filter((q) =>
          /trigger|function|chain_unique/i.test(q)
        ))
          await sql(q)
      }
    })

    const apply = async (
      p: { id: string; store_id: string },
      old_minor = 2500,
      new_minor = 2700
    ) => {
      const n = await service.beginAttempt(p.store_id, p.id)
      await service.claimApply(p.store_id, p.id, n, {
        claimed_by: "user_1",
        policy_version: "fake-v1",
        approval_id: null,
      })
      return service.recordApplied({
        store_id: p.store_id,
        proposal_id: p.id,
        old_minor,
        new_minor,
        verified_minor: new_minor,
        verification: "verified",
        applied_by: "user_1",
        applied_at: T,
      })
    }

    it("has no generated writers", () => {
      for (const name of REMOVED_WRITERS)
        expect((service as any)[name]).toBeUndefined()
      expect(REMOVED_WRITERS).toContain("updatePriceHistories")
    })

    describe("proposals", () => {
      it("creates idempotently; another price under the same key is 409", async () => {
        const input = proposal({ idempotency_key: "idem_same_1" })
        const a = await service.createProposal(input)
        const b = await service.createProposal(input)
        expect([a.created, b.created]).toEqual([true, false])
        expect(b.proposal.id).toBe(a.proposal.id)
        expect(a.proposal).toMatchObject({
          status: "proposed",
          current_minor: 2500,
          proposed_minor: 2700,
          inputs: { fixture: true },
        })
        expect(
          await failure(
            service.createProposal({ ...input, variant_id: "variant_2" })
          )
        ).toMatchObject({ code: "idempotency_conflict", status: 409 })
      })

      it("store isolation: another store's proposal is 404 and cannot be moved", async () => {
        const { proposal: p } = await service.createProposal(proposal())
        expect(
          await failure(service.getProposal("acstore_b", p.id))
        ).toMatchObject({ status: 404 })
        expect(
          await failure(service.rejectProposal("acstore_b", p.id, "user_1"))
        ).toMatchObject({ status: 404 })
        expect(
          await failure(
            service.claimApply("acstore_b", p.id, 1, {
              claimed_by: "user_1",
              policy_version: "x",
              approval_id: null,
            })
          )
        ).toMatchObject({ status: 404 })
        expect(await service.listProposals({ store_id: "acstore_b" })).toEqual(
          []
        )
        expect(
          (
            await service.listProposals({
              store_id: "acstore_a",
              status: "proposed",
            })
          ).map((x) => x.id)
        ).toContain(p.id)
        expect(
          await failure(service.getProposal("acstore_a", "bad id!"))
        ).toMatchObject({ status: 404 })
      })

      it("moves only from the allowed statuses", async () => {
        const { proposal: p } = await service.createProposal(proposal())
        expect(p.apply_attempt).toBe(0)
        expect(await service.beginAttempt(p.store_id, p.id)).toBe(1)
        const claimed = await service.claimApply(p.store_id, p.id, 1, {
          claimed_by: "user_1",
          policy_version: "v1",
          approval_id: "apr_1",
        })
        expect(claimed).toMatchObject({
          status: "applying",
          policy_version: "v1",
          approval_id: "apr_1",
        })
        expect(
          (
            await service.claimApply(p.store_id, p.id, 1, {
              claimed_by: "user_1",
              policy_version: "v2",
              approval_id: null,
            })
          ).policy_version
        ).toBe("v1")
        expect(claimed.claimed_by).toBe("user_1")
        const released = await service.releaseApply(p.store_id, p.id)
        expect(released).toMatchObject({
          status: "proposed",
          apply_attempt: 2,
          claimed_by: null,
          policy_version: null,
        })
        // The released attempt can no longer claim; the next attempt can.
        expect(
          await failure(
            service.claimApply(p.store_id, p.id, 1, {
              claimed_by: "user_1",
              policy_version: "v1",
              approval_id: null,
            })
          )
        ).toMatchObject({ code: "proposal_not_open" })
        // An attempt taken but superseded by a newer one cannot claim.
        expect(await service.beginAttempt(p.store_id, p.id)).toBe(3)
        expect(
          await failure(
            service.claimApply(p.store_id, p.id, 2, {
              claimed_by: "user_2",
              policy_version: "v3",
              approval_id: null,
            })
          )
        ).toMatchObject({ code: "proposal_not_open" })
        expect(
          (
            await service.claimApply(p.store_id, p.id, 3, {
              claimed_by: "user_2",
              policy_version: "v3",
              approval_id: null,
            })
          ).claimed_by
        ).toBe("user_2")
        await service.releaseApply(p.store_id, p.id)
        expect(
          (await service.rejectProposal(p.store_id, p.id, "user_2")).status
        ).toBe("rejected")
        expect(
          await failure(service.beginAttempt(p.store_id, p.id))
        ).toMatchObject({ code: "proposal_not_open", status: 409 })
        expect(
          await failure(
            service.claimApply(p.store_id, p.id, 1, {
              claimed_by: "user_1",
              policy_version: "v1",
              approval_id: null,
            })
          )
        ).toMatchObject({ code: "proposal_not_open", status: 409 })
        expect(
          await failure(service.markStale(p.store_id, p.id, 1))
        ).toMatchObject({ code: "proposal_not_open" })
        const { proposal: q } = await service.createProposal(proposal())
        expect(await service.markStale(q.store_id, q.id, 2600)).toMatchObject({
          status: "stale",
          conflict_minor: 2600,
        })
      })

      it("two concurrent claims of one proposal: both see applying, one history entry only", async () => {
        const { proposal: p } = await service.createProposal(proposal())
        const results = await Promise.allSettled([apply(p), apply(p)])
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
        expect(
          (
            results.find(
              (r) => r.status === "rejected"
            ) as PromiseRejectedResult
          ).reason.code
        ).toBe("proposal_not_open")
        expect(
          await service.listHistory({ store_id: p.store_id })
        ).toHaveLength(1)
      })
    })

    describe("history", () => {
      it("chains entries per price and marks the proposal applied", async () => {
        const { proposal: p } = await service.createProposal(proposal())
        const first = await apply(p)
        expect(first.proposal).toMatchObject({
          status: "applied",
          decided_by: "user_1",
        })
        expect(first.history).toMatchObject({
          old_minor: 2500,
          new_minor: 2700,
          prev_history_id: null,
          verification: "verified",
          policy_version: "fake-v1",
        })
        const { proposal: q } = await service.createProposal(
          proposal({ current_minor: 2700, proposed_minor: 2600 })
        )
        const second = await apply(q, 2700, 2600)
        expect(second.history.prev_history_id).toBe(first.history.id)
        expect(
          (await service.latestHistory("acstore_a", "variant_1", null))!.id
        ).toBe(second.history.id)
        expect(
          await service.latestHistory("acstore_a", "variant_1", "reg_de")
        ).toBeNull()
        expect(
          (await service.getHistory("acstore_a", first.history.id)).id
        ).toBe(first.history.id)
        expect(
          await failure(service.getHistory("acstore_b", first.history.id))
        ).toMatchObject({ status: 404 })
        expect(await service.listHistory({ store_id: "acstore_b" })).toEqual([])
      })

      it("concurrent appends on one price never share a previous entry", async () => {
        const ps = await Promise.all(
          [1, 2, 3].map(() => service.createProposal(proposal()))
        )
        await Promise.allSettled(ps.map(({ proposal: p }) => apply(p)))
        const rows = await sql(
          `select "prev_history_id" from "price_history" where "store_id" = 'acstore_a'`
        )
        const prevs = rows.map((r: any) => r.prev_history_id ?? "null")
        expect(new Set(prevs).size).toBe(prevs.length)
      })

      it("is insert only in the database", async () => {
        const { proposal: p } = await service.createProposal(proposal())
        const { history } = await apply(p)
        await expect(
          sql(`update "price_history" set "new_minor" = 1 where "id" = ?`, [
            history.id,
          ])
        ).rejects.toThrow(/pricing_insert_only/)
        await expect(
          sql(`delete from "price_history" where "id" = ?`, [history.id])
        ).rejects.toThrow(/pricing_insert_only/)
      })
    })

    describe("alerts", () => {
      const raise = (kind: any = "margin_below_minimum", seen_at = T) =>
        service.raiseAlert({
          store_id: "acstore_a",
          variant_id: "variant_1",
          region_id: null,
          kind,
          severity: "high",
          dedupe_key: `pricing:${kind}:acstore_a|variant_1|`,
          details: { margin_bp: 900 },
          seen_at,
        })

      it("FINAL-03: open margin or cost alerts hold the variant in their store only", async () => {
        const key = {
          store_id: "acstore_a",
          variant_id: "variant_1",
          region_id: null,
        }
        expect(await service.heldVariants("acstore_a", ["variant_1"])).toEqual(
          []
        )
        // a stale exchange rate warns only
        await raise("exchange_rate_stale")
        expect(await service.heldVariants("acstore_a", ["variant_1"])).toEqual(
          []
        )
        await raise("cost_data_missing")
        expect(
          await service.heldVariants("acstore_a", ["variant_1", "variant_2"])
        ).toEqual(["variant_1"])
        await raise("margin_below_minimum")
        // another store and another variant are not held
        expect(await service.heldVariants("acstore_b", ["variant_1"])).toEqual(
          []
        )
        expect(await service.heldVariants("acstore_a", ["variant_2"])).toEqual(
          []
        )
        // the cost data came back: the margin alert still holds
        await service.resolveAlerts(key, ["margin_below_minimum"], T)
        expect(await service.heldVariants("acstore_a", ["variant_1"])).toEqual([
          "variant_1",
        ])
        // a compliant price: nothing open, the hold ends
        await service.resolveAlerts(key, [], T)
        expect(await service.heldVariants("acstore_a", ["variant_1"])).toEqual(
          []
        )
        expect(await service.heldVariants("acstore_a", [])).toEqual([])
      })

      it("one open alert per dedupe key; resolve; a new one after resolution", async () => {
        const a = await raise()
        const later = new Date(T.getTime() + 60_000)
        const b = await raise("margin_below_minimum", later)
        expect([a.created, b.created]).toEqual([true, false])
        expect(b.alert.last_seen_at.toISOString()).toBe(later.toISOString())
        await service.linkAlertException(a.alert.id, "exc_1")
        await raise("cost_data_missing")
        expect(
          await service.resolveAlerts(
            { store_id: "acstore_a", variant_id: "variant_1", region_id: null },
            ["cost_data_missing"],
            later
          )
        ).toBe(1)
        const open = await service.listAlerts({
          store_id: "acstore_a",
          status: "open",
        })
        expect(open.map((x) => x.kind)).toEqual(["cost_data_missing"])
        const resolved = await service.listAlerts({
          store_id: "acstore_a",
          status: "resolved",
        })
        expect(resolved[0]).toMatchObject({ exception_id: "exc_1" })
        expect((await raise()).created).toBe(true)
        expect(
          await service.resolveAlerts(
            { store_id: "acstore_a", variant_id: "variant_1", region_id: null },
            [],
            later
          )
        ).toBe(2)
        expect(await service.listAlerts({ store_id: "acstore_b" })).toEqual([])
      })

      it("acknowledge: one append-only record per alert, idempotent, store scoped", async () => {
        const { alert } = await raise()
        const first = await service.acknowledgeAlert(
          "acstore_a",
          alert.id,
          "user_1"
        )
        expect(first.created).toBe(true)
        const second = await service.acknowledgeAlert(
          "acstore_a",
          alert.id,
          "user_2"
        )
        expect(second).toMatchObject({
          created: false,
          ack: { id: first.ack.id, acknowledged_by: "user_1" },
        })
        const [listed] = await service.listAlerts({ store_id: "acstore_a" })
        expect(listed).toMatchObject({
          id: alert.id,
          acknowledged_by: "user_1",
        })
        expect(
          await failure(service.acknowledgeAlert("acstore_b", alert.id, "u"))
        ).toMatchObject({ status: 404 })
        expect(
          await failure(service.acknowledgeAlert("acstore_a", "nope", "u"))
        ).toMatchObject({ status: 404 })
        await expect(
          sql(`update "pricing_alert_ack" set "acknowledged_by" = 'x'`)
        ).rejects.toThrow(/pricing_insert_only/)
        await expect(sql(`delete from "pricing_alert_ack"`)).rejects.toThrow(
          /pricing_insert_only/
        )
        // The alert itself is untouched and still resolves as before.
        expect(listed.status).toBe("open")
      })

      it("snapshots: the newest non-rejected proposal per price key", async () => {
        await service.createProposal(proposal({ inputs: { n: 1 } as any }))
        const { proposal: newest } = await service.createProposal(
          proposal({ inputs: { n: 2 } as any })
        )
        const { proposal: rejected } = await service.createProposal(
          proposal({ inputs: { n: 3 } as any })
        )
        await service.rejectProposal(rejected.store_id, rejected.id, "user_1")
        await service.createProposal(
          proposal({ store_id: "acstore_b", inputs: { n: 4 } as any })
        )
        const all = await service.alertSnapshots()
        expect(all).toHaveLength(2)
        const a = await service.alertSnapshots("acstore_a")
        expect(a).toEqual([
          expect.objectContaining({ proposal_id: newest.id, inputs: { n: 2 } }),
        ])
      })
    })

    describe("competitor observations and experiments", () => {
      it("records observations idempotently with their kind; insert only", async () => {
        const row = {
          variant_id: "variant_1",
          source_ref: "sim:1",
          price_minor: 2399,
          currency: "eur" as const,
          observed_at: T.toISOString(),
        }
        const src = { id: "sim_feed", kind: "simulation" as const }
        expect(
          await service.recordObservations("acstore_a", src, [row], T)
        ).toBe(1)
        expect(
          await service.recordObservations("acstore_a", src, [row], T)
        ).toBe(0)
        const [o] = await service.listObservations({
          store_id: "acstore_a",
          variant_id: "variant_1",
        })
        expect(o).toMatchObject({
          kind: "simulation",
          price_minor: 2399,
          source_id: "sim_feed",
        })
        expect(
          await service.listObservations({ store_id: "acstore_b" })
        ).toEqual([])
        await expect(
          sql(`delete from "competitor_observation"`)
        ).rejects.toThrow(/pricing_insert_only/)
      })

      it("experiments are designs; cancel once; store scoped", async () => {
        const e = await service.createExperiment({
          store_id: "acstore_a",
          variant_id: "variant_1",
          name: "Test",
          metric: "conversion_rate",
          design: DESIGN,
          arms: [
            { label: "control", price_minor: 2500 },
            { label: "higher", price_minor: 2700 },
          ],
          created_by: "user_1",
        })
        expect(e).toMatchObject({
          status: "design",
          arms: [{ label: "control" }, { label: "higher" }],
          design: {
            hypothesis: DESIGN.hypothesis,
            outcome_analysis: "two_proportion_z",
          },
        })
        expect(
          await failure(service.getExperiment("acstore_b", e.id))
        ).toMatchObject({ status: 404 })
        expect(
          (await service.listExperiments("acstore_a")).map((x) => x.id)
        ).toEqual([e.id])
        expect(
          await service.cancelExperiment("acstore_a", e.id, "user_1")
        ).toMatchObject({ status: "cancelled", cancelled_by: "user_1" })
        expect(
          await failure(service.cancelExperiment("acstore_a", e.id, "user_1"))
        ).toMatchObject({ code: "experiment_not_open" })
      })

      it("cost profiles: newest counts, store scoped, insert only", async () => {
        const base = {
          store_id: "acstore_a",
          market: "nl",
          currency: "eur",
          rule_set: {
            version: "r1",
            min_contribution_margin_bp: 2000,
            max_change_bp: 2000,
            min_hours_between_changes: 0,
            rounding: "none" as const,
          },
          components: {
            supplier_shipping: { amount_minor: 300, class: "known" as const },
          },
          fee_schedule: {
            fee_bp: 150,
            fee_fixed_minor: 25,
            class: "known" as const,
          },
          entered_by: "user_1",
        }
        expect(await service.latestCostProfile("acstore_a")).toBeNull()
        const first = await service.addCostProfile(base)
        const second = await service.addCostProfile({
          ...base,
          rule_set: { ...base.rule_set, version: "r2" },
          fee_schedule: null,
        })
        expect(second.entered_at >= first.entered_at).toBe(true)
        expect(await service.latestCostProfile("acstore_a")).toMatchObject({
          id: second.id,
          rule_set: { version: "r2" },
          fee_schedule: null,
          components: base.components,
        })
        expect(
          (await service.listCostProfiles({ store_id: "acstore_a" })).map(
            (p) => p.id
          )
        ).toEqual([second.id, first.id])
        expect(await service.latestCostProfile("acstore_b")).toBeNull()
        expect(
          await failure(service.latestCostProfile("bad id!"))
        ).toMatchObject({ status: 404 })
        await expect(
          sql(`update "pricing_cost_profile" set "currency" = 'gbp'`)
        ).rejects.toThrow(/pricing_insert_only/)
        await expect(sql(`delete from "pricing_cost_profile"`)).rejects.toThrow(
          /pricing_insert_only/
        )
      })
    })
  },
})
