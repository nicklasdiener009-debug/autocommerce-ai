import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { LIFECYCLE_MODULE } from "../../src/modules/lifecycle"
import { LifecycleError } from "../../src/modules/lifecycle/errors"
import type LifecycleModuleService from "../../src/modules/lifecycle/service"
import { runBackfill } from "../../src/modules/lifecycle/backfill"
import { containerPorts } from "../../src/scripts/lifecycle-backfill"
import { SUPPLIER_CATALOGUE_MODULE } from "../../src/modules/supplier-catalogue"
import { SUPPLIER_SYNC_MODULE } from "../../src/modules/supplier-sync"

/**
 * Lifecycle module and admin routes (product-lifecycle.md sections 2, 4, 5.1
 * and 9) on real Postgres: gates (409), approvals only by admin users (403
 * for secret API keys), expiry and hash on read, strict schemas, 401 without
 * admin auth, shared rate limit, idempotent back-fill. Synthetic data only.
 */

applyTestEnv()
process.env.LIFECYCLE_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(180 * 1000)

const SYSTEM = { actor_type: "system" as const, actor_id: "test" }

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let svc: LifecycleModuleService
    let admin: { headers: Record<string, string> }
    let basic: { headers: Record<string, string> }
    let userId = ""
    const ok = { validateStatus: () => true }

    beforeAll(async () => {
      container = getContainer()
      svc = container.resolve(LIFECYCLE_MODULE)
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "lifecycle-routes@example.test" })
      userId = user.id
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [
            {
              provider: "emailpass",
              entity_id: "lifecycle-routes@example.test",
            },
          ],
          app_metadata: { user_id: user.id },
        })
      const token = generateJwtToken(
        {
          actor_id: user.id,
          actor_type: "user",
          auth_identity_id: identity.id,
          app_metadata: { user_id: user.id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
      admin = { headers: { authorization: `Bearer ${token}` } }
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "lifecycle-routes-test",
        type: "secret",
        created_by: user.id,
      })
      basic = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
    })

    const step = (link_id: string, from: number | null, to: number) =>
      svc.recordTransition({
        link_id,
        from: from as any,
        to: to as any,
        actor: SYSTEM,
        evidence_ref: `ev_${to}`,
        rule_version: "test-v1",
      })
    const errCode = async (p: Promise<unknown>) => {
      try {
        await p
        return null
      } catch (e) {
        return e instanceof LifecycleError ? `${e.status} ${e.code}` : String(e)
      }
    }
    const future = () => new Date(Date.now() + 3600_000)

    it("records transitions through the gates (409 gate_not_met) and allows back moves", async () => {
      expect(await svc.currentState("splink_gate")).toBeNull()
      expect(await errCode(step("splink_gate", null, 2))).toBe(
        "409 gate_not_met"
      )
      await step("splink_gate", null, 1)
      await step("splink_gate", 1, 2)
      expect(await errCode(step("splink_gate", 2, 4))).toBe("409 gate_not_met")
      expect(await errCode(step("splink_gate", 1, 2))).toBe("409 gate_not_met")
      expect(await errCode(step("splink_gate", 2, 2))).toBe(
        "400 invalid_transition"
      )
      await step("splink_gate", 2, 3)
      await step("splink_gate", 3, 4)
      await step("splink_gate", 4, 3)
      expect(await svc.currentState("splink_gate")).toBe(3)
      const events = await svc.listEvents("splink_gate")
      expect(events.map((e) => [e.from, e.to])).toEqual([
        [null, 1],
        [1, 2],
        [2, 3],
        [3, 4],
        [4, 3],
      ])
      for (let i = 1; i < events.length; i++)
        expect(events[i].at.getTime()).toBeGreaterThan(
          events[i - 1].at.getTime()
        )
      expect(
        await errCode(
          svc.recordTransition({
            ...events[0],
            actor: { actor_type: "user", actor_id: "x" } as any,
            from: 3,
            to: 4,
          })
        )
      ).toBe("400 invalid_request")
    })

    it("serialises concurrent writers: one wins, the rest get 409", async () => {
      await step("splink_race", null, 1)
      const results = await Promise.all(
        Array.from({ length: 8 }, () => errCode(step("splink_race", 1, 2)))
      )
      expect(results.filter((r) => r === null).length).toBe(1)
      expect(results.filter((r) => r === "409 gate_not_met").length).toBe(7)
      expect((await svc.listEvents("splink_race")).length).toBe(2)
    })

    it("refuses the generated writers (append-only events, approvals only via decideApproval)", async () => {
      const s = svc as any
      for (const m of [
        "createLifecycleEventRecords",
        "updateLifecycleEventRecords",
        "deleteLifecycleEventRecords",
        "softDeleteLifecycleEventRecords",
        "createApprovalRecords",
        "updateApprovalRecords",
        "deleteApprovalRecords",
      ])
        expect([
          m,
          await errCode(s[m]({ id: "x", decision: "approved" })),
        ]).toEqual([m, "403 write_forbidden"])
    })

    it("answers GET /admin/ac/lifecycle/:link_id with events and current state", async () => {
      await step("splink_get", null, 1)
      await step("splink_get", 1, 2)
      await step("splink_get", 2, 3)
      const r = await api.get("/admin/ac/lifecycle/splink_get", {
        ...ok,
        ...admin,
      })
      expect(r.status).toBe(200)
      expect(r.data.link_id).toBe("splink_get")
      expect(r.data.current_state).toBe(3)
      expect(r.data.events.map((e: { to: number }) => e.to)).toEqual([1, 2, 3])
      const missing = await api.get("/admin/ac/lifecycle/splink_none", {
        ...ok,
        ...admin,
      })
      expect([missing.status, missing.data.code]).toEqual([404, "not_found"])
      const bad = await api.get("/admin/ac/lifecycle/bad%20id", {
        ...ok,
        ...admin,
      })
      expect(bad.status).toBe(404)
    })

    it("answers 401 on every route without admin auth or with a publishable key", async () => {
      const pk = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "lifecycle-pk",
        type: "publishable",
        created_by: userId,
      })
      for (const [m, p] of [
        ["get", "/admin/ac/lifecycle/splink_gate"],
        ["get", "/admin/ac/approvals"],
        ["post", "/admin/ac/approvals/appr_x/decision"],
      ]) {
        for (const headers of [{}, { "x-publishable-api-key": pk.token }]) {
          const r =
            m === "get"
              ? await api.get(p, { ...ok, headers })
              : await api.post(p, { decision: "approved" }, { ...ok, headers })
          expect([p, r.status]).toEqual([p, 401])
        }
      }
      for (const p of [
        "/store/ac/lifecycle/splink_gate",
        "/store/ac/approvals",
      ]) {
        const r = await api.get(p, {
          ...ok,
          headers: { "x-publishable-api-key": pk.token },
        })
        expect([p, r.status]).toEqual([p, 404])
      }
    })

    it("lets only a signed-in admin user decide; a secret API key gets 403 and changes nothing", async () => {
      const a = await svc.requestApproval({
        subject_type: "launch",
        subject_id: "lpkg_1",
        actor: { actor_type: "agent", actor_id: "research-agent" },
        expires_at: future(),
        evidence_snapshot_hash: "hash-1",
      })
      expect(a.decision).toBe("pending")
      // The key is a valid admin credential: reads succeed.
      const list = await api.get("/admin/ac/approvals", { ...ok, ...basic })
      expect(list.status).toBe(200)
      const denied = await api.post(
        `/admin/ac/approvals/${a.id}/decision`,
        { decision: "approved" },
        { ...ok, ...basic }
      )
      expect([denied.status, denied.data.code]).toEqual([
        403,
        "approval_forbidden",
      ])
      expect((await svc.getApproval(a.id))!.decision).toBe("pending")
      // The service itself refuses non-user contexts too, including a valid
      // user actor whose ID does not resolve to a live admin user.
      const userResolvers = [
        {
          retrieveUser: async () => {
            throw new Error("not found")
          },
        },
        { retrieveUser: async () => ({ id: userId, deleted_at: new Date() }) },
        { retrieveUser: async () => ({ id: "user_other" }) },
      ]
      for (const users of userResolvers) {
        expect(
          await errCode(
            svc.decideApproval(
              a.id,
              { decision: "approved" },
              { actor_type: "user", actor_id: userId },
              users as any
            )
          )
        ).toBe("403 approval_forbidden")
      }
      for (const ctx of [
        { actor_type: "api-key", actor_id: "apk_1" },
        { actor_type: "user", actor_id: "invalid.actor" },
        { actor_type: "user" },
        undefined,
      ])
        expect(
          await errCode(
            svc.decideApproval(
              a.id,
              { decision: "approved" },
              ctx as any,
              undefined as any
            )
          )
        ).toBe("403 approval_forbidden")
      const launchBinding = {
        subject_type: "launch" as const,
        subject_id: "lpkg_1",
        store_id: null,
      }
      expect(await svc.isApprovalValid(a.id, launchBinding, "hash-1")).toBe(
        false
      )

      const r = await api.post(
        `/admin/ac/approvals/${a.id}/decision`,
        { decision: "approved", note: "evidence_reviewed" },
        { ...ok, ...admin }
      )
      expect(r.status).toBe(200)
      expect(r.data.approval).toMatchObject({
        decision: "approved",
        decided_by: userId,
        note: "evidence_reviewed",
      })
      expect(await svc.isApprovalValid(a.id, launchBinding, "hash-1")).toBe(
        true
      )
      expect(
        await svc.isApprovalValid(
          a.id,
          { ...launchBinding, store_id: "store_specific" },
          "hash-1"
        )
      ).toBe(false)
      // Hash mismatch and expiry are checked on read.
      expect(await svc.isApprovalValid(a.id, launchBinding, "hash-2")).toBe(
        false
      )
      expect(
        await svc.isApprovalValid(
          a.id,
          launchBinding,
          "hash-1",
          new Date(Date.now() + 7200_000)
        )
      ).toBe(false)
      expect((await svc.getApproval(a.id))!.decision).toBe("approved")

      const again = await api.post(
        `/admin/ac/approvals/${a.id}/decision`,
        { decision: "rejected" },
        { ...ok, ...admin }
      )
      expect([again.status, again.data.code]).toEqual([
        409,
        "approval_already_decided",
      ])
    })

    it("binds approvals to subject/store and consumes price approval atomically with the guarded write", async () => {
      const a = await svc.requestApproval({
        subject_type: "price",
        subject_id: "price_consumable",
        store_id: "store_1",
        actor: SYSTEM,
        expires_at: future(),
        evidence_snapshot_hash: "price-hash",
      })
      const binding = {
        subject_type: "price" as const,
        subject_id: "price_consumable",
        store_id: "store_1",
      }
      expect(await svc.isApprovalValid(a.id, binding, "price-hash")).toBe(false)
      const wrongSubject = { ...binding, subject_id: "price_other" }
      const wrongSubjectType = { ...binding, subject_type: "policy" as const }
      const wrongStore = { ...binding, store_id: "store_2" }
      const missingStore = { ...binding, store_id: null }
      await api.post(
        `/admin/ac/approvals/${a.id}/decision`,
        { decision: "approved" },
        { ...ok, ...admin }
      )
      expect(await svc.isApprovalValid(a.id, binding, "price-hash")).toBe(true)
      expect(await svc.isApprovalValid(a.id, wrongSubject, "price-hash")).toBe(
        false
      )
      expect(
        await svc.isApprovalValid(a.id, wrongSubjectType, "price-hash")
      ).toBe(false)
      expect(await svc.isApprovalValid(a.id, wrongStore, "price-hash")).toBe(
        false
      )
      expect(await svc.isApprovalValid(a.id, missingStore, "price-hash")).toBe(
        false
      )
      expect(await svc.isApprovalValid(a.id, binding, "stale-hash")).toBe(false)

      const staleWrite = await errCode(
        svc.consumeApproval(
          a.id,
          binding,
          async () => "stale-price-hash",
          async () => "must not run"
        )
      )
      expect(staleWrite).toBe("409 approval_invalid")

      const failedWrite = await errCode(
        svc.consumeApproval(
          a.id,
          binding,
          async (tx) => {
            await tx.execute("select 1")
            return "price-hash"
          },
          async (tx) => {
            await tx.execute(
              `insert into "lifecycle_event" ("id", "link_id", "product_id", "store_id", "from", "to", "at", "actor_type", "actor_id", "evidence_ref", "rule_version")
               values (?, ?, null, null, null, 1, ?, 'system', ?, ?, ?)`,
              [
                "lcevt_rollback",
                "splink_consume_rollback",
                new Date(),
                "test",
                "test",
                "v1",
              ]
            )
            throw new Error("guarded write failed")
          }
        )
      )
      expect(failedWrite).toContain("guarded write failed")
      expect(await svc.listEvents("splink_consume_rollback")).toEqual([])
      expect(await svc.isApprovalValid(a.id, binding, "price-hash")).toBe(true)

      let hashTransaction: unknown
      expect(
        await svc.consumeApproval(
          a.id,
          binding,
          async (tx) => {
            hashTransaction = tx
            await tx.execute("select 1")
            return "price-hash"
          },
          async (tx) => {
            expect(tx).toBe(hashTransaction)
            return "guarded"
          }
        )
      ).toBe("guarded")
      expect(await svc.isApprovalValid(a.id, binding, "price-hash")).toBe(false)
      expect(
        await errCode(
          svc.consumeApproval(
            a.id,
            binding,
            async () => "price-hash",
            async () => "again"
          )
        )
      ).toBe("409 approval_invalid")
    })

    it("consumes price and publication approvals once under concurrent consumers", async () => {
      for (const subject_type of ["price", "publication"] as const) {
        const subject_id = `one_shot_${subject_type}`
        const a = await svc.requestApproval({
          subject_type,
          subject_id,
          actor: SYSTEM,
          expires_at: future(),
          evidence_snapshot_hash: `hash_${subject_type}`,
        })
        await api.post(
          `/admin/ac/approvals/${a.id}/decision`,
          { decision: "approved" },
          { ...ok, ...admin }
        )
        const binding = { subject_type, subject_id, store_id: null }
        let effects = 0
        const outcomes = await Promise.all(
          Array.from({ length: 2 }, async () => {
            try {
              await svc.consumeApproval(
                a.id,
                binding,
                async (tx) => {
                  await tx.execute("select 1")
                  return `hash_${subject_type}`
                },
                async () => {
                  effects += 1
                  await new Promise((resolve) => setTimeout(resolve, 20))
                  return "written"
                }
              )
              return "written"
            } catch (error) {
              return error instanceof LifecycleError
                ? error.code
                : String(error)
            }
          })
        )
        expect(
          outcomes.filter((outcome) => outcome === "written")
        ).toHaveLength(1)
        expect(effects).toBe(1)
        expect(
          await svc.isApprovalValid(a.id, binding, `hash_${subject_type}`)
        ).toBe(false)
      }
    })

    it("validates decision bodies and query strictly (400) and answers 404 for unknown IDs", async () => {
      const a = await svc.requestApproval({
        subject_type: "price",
        subject_id: "price_1",
        actor: SYSTEM,
        expires_at: future(),
        evidence_snapshot_hash: "h",
      })
      for (const body of [
        {},
        { decision: "approve" },
        { decision: "approved", extra: 1 },
        { decision: "approved", note: "x".repeat(1001) },
        { decision: "approved", decided_by: "someone" },
        { decision: "approved", note: "contact jane@example.test" },
        { decision: "approved", note: "phone +1 (555) 123-4567" },
      ]) {
        const r = await api.post(`/admin/ac/approvals/${a.id}/decision`, body, {
          ...ok,
          ...admin,
        })
        expect([
          JSON.stringify(body).slice(0, 40),
          r.status,
          r.data.code,
        ]).toEqual([JSON.stringify(body).slice(0, 40), 400, "invalid_request"])
      }
      const piiErrorLog = jest
        .spyOn(console, "error")
        .mockImplementation(() => {})
      try {
        for (const note of [
          "Jane Doe",
          "Reviewed by Jane Doe",
          "123 Main Street",
        ]) {
          const response = await api.post(
            `/admin/ac/approvals/${a.id}/decision`,
            { decision: "approved", note },
            { ...ok, ...admin }
          )
          expect([response.status, response.data.code]).toEqual([
            400,
            "invalid_request",
          ])
          expect(JSON.stringify(response.data)).not.toContain(note)
          expect(JSON.stringify(piiErrorLog.mock.calls)).not.toContain(note)
        }
      } finally {
        piiErrorLog.mockRestore()
      }
      const unknown = await api.post(
        "/admin/ac/approvals/appr_missing/decision",
        { decision: "approved" },
        { ...ok, ...admin }
      )
      expect([unknown.status, unknown.data.code]).toEqual([404, "not_found"])
      for (const q of [
        "?foo=1",
        "?limit=0",
        "?decision=granted",
        "?subject_type=x",
      ]) {
        const r = await api.get(`/admin/ac/approvals${q}`, { ...ok, ...admin })
        expect([q, r.status, r.data.code]).toEqual([q, 400, "invalid_request"])
      }
      for (const expires_at of [
        new Date(Date.now() - 1000),
        new Date(Date.now() + 31 * 24 * 60 * 60 * 1000),
      ]) {
        expect(
          await errCode(
            svc.requestApproval({
              subject_type: "launch",
              subject_id: "x",
              actor: SYSTEM,
              expires_at,
              evidence_snapshot_hash: "h",
            })
          )
        ).toBe("400 invalid_request")
      }
    })

    it("reads expiry on list and refuses to decide an expired approval (409), never editing the row", async () => {
      const a = await svc.requestApproval({
        subject_type: "publication",
        subject_id: "pub_exp",
        actor: SYSTEM,
        expires_at: new Date(Date.now() + 1500),
        evidence_snapshot_hash: "h",
      })
      await new Promise((r) => setTimeout(r, 1700))
      const r = await api.post(
        `/admin/ac/approvals/${a.id}/decision`,
        { decision: "approved" },
        { ...ok, ...admin }
      )
      expect([r.status, r.data.code]).toEqual([409, "approval_expired"])
      expect((await svc.getApproval(a.id))!.decision).toBe("pending")
      const list = await api.get(
        "/admin/ac/approvals?decision=expired&subject_id=pub_exp",
        {
          ...ok,
          ...admin,
        }
      )
      expect(list.status).toBe(200)
      expect(list.data.count).toBe(1)
      expect(list.data.approvals[0]).toMatchObject({
        id: a.id,
        decision: "expired",
        stored_decision: "pending",
      })
      const pending = await api.get(
        "/admin/ac/approvals?decision=pending&subject_id=pub_exp",
        {
          ...ok,
          ...admin,
        }
      )
      expect(pending.data.count).toBe(0)
    })

    it("filters approvals by store_id: A never returns B, omitted returns both, unknown store is 400", async () => {
      const sc = container.resolve(Modules.SALES_CHANNEL) as any
      const [chA, chB] = await sc.createSalesChannels([
        { name: "Scope A" },
        { name: "Scope B" },
      ])
      const mk = (store_id: string) =>
        svc.requestApproval({
          subject_type: "publication",
          subject_id: "scope_prod",
          store_id,
          actor: SYSTEM,
          expires_at: new Date(Date.now() + 60 * 60 * 1000),
          evidence_snapshot_hash: "scope-hash",
        })
      const a = await mk(chA.id)
      const b = await mk(chB.id)
      const get = (q: string) =>
        api.get(`/admin/ac/approvals?subject_id=scope_prod${q}`, {
          ...ok,
          ...admin,
        })
      const ra = await get(`&store_id=${chA.id}`)
      expect(ra.status).toBe(200)
      expect(ra.data.approvals.map((x: any) => x.id)).toEqual([a.id])
      const rb = await get(`&store_id=${chB.id}`)
      expect(rb.data.approvals.map((x: any) => x.id)).toEqual([b.id])
      const both = await get("")
      expect(both.data.approvals.map((x: any) => x.id).sort()).toEqual(
        [a.id, b.id].sort()
      )
      const bad = await get("&store_id=sc_missing")
      expect([bad.status, bad.data.code]).toEqual([400, "store_not_found"])
      const malformed = await get("&store_id=a%20b")
      expect(malformed.status).toBe(400)
    })

    it("back-fills states 1-2 from links and run reports; a second run writes nothing", async () => {
      const runs = container.resolve(SUPPLIER_SYNC_MODULE) as any
      const [run] = await runs.createSupplierSyncRuns([
        {
          supplier_id: "acme-lc",
          domain: "catalogue",
          kind: "full_import",
          effective_kind: "full_import",
          trigger: "manual",
          status: "succeeded",
          started_at: new Date(),
          finished_at: new Date(),
          counts: {},
          error_summary: {},
          source_meta: {},
          quarantine: [],
        },
      ])
      const links = container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
      const base = {
        supplier_id: "acme-lc",
        variants: [],
        provenance: {},
        data: {},
        last_run_id: run.id,
        last_result: "applied",
        last_seen_at: new Date(),
      }
      const created = await links.createSupplierProductLinks([
        {
          ...base,
          external_product_id: "P1",
          product_id: "prod_lc1",
          content_hash: "h1",
        },
        {
          ...base,
          external_product_id: "P2",
          product_id: null,
          content_hash: null,
        },
        {
          ...base,
          external_product_id: "P3",
          product_id: "prod_lc3",
          content_hash: "h3",
          last_result: "quarantined",
          quarantine: ["bad_gtin"],
        },
      ])
      const first = await runBackfill(containerPorts(container))
      expect(first.links).toBeGreaterThanOrEqual(3)
      expect(first.written).toEqual({ to_1: 3, to_2: 1 })
      const [p1, p2, p3] = created.map((l: { id: string }) => l.id)
      expect(await svc.currentState(p1)).toBe(2)
      expect(await svc.currentState(p2)).toBe(1)
      expect(await svc.currentState(p3)).toBe(1)
      const ev = await svc.listEvents(p1)
      expect(ev.map((e) => [e.to, e.evidence_ref, e.actor_type])).toEqual([
        [1, run.id, "system"],
        [2, p1, "system"],
      ])
      const second = await runBackfill(containerPorts(container))
      expect(second.written).toEqual({ to_1: 0, to_2: 0 })
      expect((await svc.listEvents(p1)).length).toBe(2)
    })

    it("answers 429 over the shared lifecycle_admin_ip limit", async () => {
      const previous = process.env.LIFECYCLE_ADMIN_RATE_LIMIT
      process.env.LIFECYCLE_ADMIN_RATE_LIMIT = "1"
      try {
        const statuses: number[] = []
        for (let i = 0; i < 3; i++)
          statuses.push(
            (await api.get("/admin/ac/approvals", { ...ok, ...admin })).status
          )
        expect(statuses[statuses.length - 1]).toBe(429)
      } finally {
        process.env.LIFECYCLE_ADMIN_RATE_LIMIT = previous
      }
    })
  },
})
