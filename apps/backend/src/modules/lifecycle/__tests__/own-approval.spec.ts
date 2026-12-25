import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import Approval from "../models/approval"
import LifecycleEvent from "../models/lifecycle-event"
import type LifecycleModuleService from "../service"

/**
 * B183-08 fix round (lead DEC, M1 of reports-0915/B183-08): an agent's
 * launch or publication request is approved by the owner in one step; the
 * owner's own request is a governance change (typed phrase after 15 minutes,
 * requester only, password checked by the route); a requester never approves
 * its own request.
 */

jest.setTimeout(180000)

const OWNER = "user_owner"
const OTHER = "user_other"
const users = {
  retrieveUser: async (id: string) => ({ id, deleted_at: null }),
}
const as = (actor_id: string) => ({ actor_type: "user", actor_id })

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number }
  }
  throw new Error("did not throw")
}

moduleIntegrationTestRunner<LifecycleModuleService>({
  moduleName: "lifecycle",
  resolve: "./src/modules/lifecycle",
  moduleModels: [Approval, LifecycleEvent],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)

    let n = 0
    const request = (
      actor: { actor_type: "admin" | "agent" | "system"; actor_id: string },
      subject_type: "launch" | "publication" = "launch"
    ) =>
      service.requestApproval({
        subject_type,
        subject_id: `pkg_${++n}`,
        store_id: "store_a",
        actor,
        expires_at: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        evidence_snapshot_hash: "h".repeat(64),
      })

    const backdate = (id: string, minutes: number) =>
      sql(
        `update "approval" set "requested_at" = now() - (? * interval '1 minute') where "id" = ?`,
        [minutes, id]
      )

    const decision = async (id: string) =>
      (await service.getApproval(id))?.decision

    describe("own lifecycle approvals (B183-08)", () => {
      it("the owner approves an agent's request in one step", async () => {
        const a = await request({
          actor_type: "agent",
          actor_id: "apk_research",
        })
        await expect(
          service.decideApproval(
            a.id,
            { decision: "approved" },
            as(OWNER),
            users
          )
        ).resolves.toMatchObject({ decision: "approved", decided_by: OWNER })
      })

      it("the owner's own request is never approved in one click", async () => {
        const a = await request({ actor_type: "admin", actor_id: OWNER })
        await backdate(a.id, 60)
        expect(
          await failure(
            service.decideApproval(
              a.id,
              { decision: "approved" },
              as(OWNER),
              users
            )
          )
        ).toMatchObject({ code: "owner_request_needs_confirm", status: 409 })
        expect(await decision(a.id)).toBe("pending")
        // the reserved note cannot be set on the decision route
        expect(
          await failure(
            service.decideApproval(
              a.id,
              { decision: "approved", note: "owner_confirmed" },
              as(OTHER),
              users
            )
          )
        ).toMatchObject({ status: 400 })
        // rejecting one's own request stays possible (a safe step)
        const b = await request({ actor_type: "admin", actor_id: OWNER })
        await expect(
          service.decideApproval(
            b.id,
            { decision: "rejected" },
            as(OWNER),
            users
          )
        ).resolves.toMatchObject({ decision: "rejected" })
      })

      it("a requester never approves its own request, whatever its type", async () => {
        const a = await request({ actor_type: "agent", actor_id: OWNER })
        expect(
          await failure(
            service.decideApproval(
              a.id,
              { decision: "approved" },
              as(OWNER),
              users
            )
          )
        ).toMatchObject({ code: "self_approval_forbidden", status: 403 })
        // and the confirm path is only for an admin's own request
        await backdate(a.id, 60)
        expect(
          await failure(
            service.confirmOwnApproval(
              a.id,
              { phrase: "APPROVE LAUNCH" },
              as(OWNER),
              users
            )
          )
        ).toMatchObject({ code: "not_own_request", status: 403 })
        // non-user actors never decide or confirm
        for (const auth of [
          { actor_type: "api-key", actor_id: "apk_research" },
          undefined,
        ]) {
          expect(
            await failure(
              service.decideApproval(
                a.id,
                { decision: "approved" },
                auth,
                users
              )
            )
          ).toMatchObject({ status: 403 })
          expect(
            await failure(
              service.confirmOwnApproval(
                a.id,
                { phrase: "APPROVE LAUNCH" },
                auth,
                users
              )
            )
          ).toMatchObject({ status: 403 })
        }
        expect(await decision(a.id)).toBe("pending")
      })

      it("own request: phrase, 15 minute delay and requester only", async () => {
        const a = await request(
          { actor_type: "admin", actor_id: OWNER },
          "publication"
        )
        const confirm = (phrase: string, who = OWNER) =>
          service.confirmOwnApproval(a.id, { phrase }, as(who), users)
        expect(await failure(confirm("APPROVE PUBLICATION"))).toMatchObject({
          code: "cooling_off_active",
          status: 409,
        })
        await backdate(a.id, 14)
        expect(await failure(confirm("APPROVE PUBLICATION"))).toMatchObject({
          code: "cooling_off_active",
        })
        await backdate(a.id, 16)
        for (const wrong of [
          "APPROVE LAUNCH",
          "approve publication",
          "APPROVE PUBLICATION ",
        ])
          expect(await failure(confirm(wrong))).toMatchObject({
            code: "confirmation_phrase_mismatch",
            status: 400,
          })
        expect(
          await failure(confirm("APPROVE PUBLICATION", OTHER))
        ).toMatchObject({ code: "not_own_request", status: 403 })
        expect(await decision(a.id)).toBe("pending")
        await expect(confirm("APPROVE PUBLICATION")).resolves.toMatchObject({
          decision: "approved",
          decided_by: OWNER,
          note: "owner_confirmed",
        })
        expect(await failure(confirm("APPROVE PUBLICATION"))).toMatchObject({
          code: "approval_already_decided",
          status: 409,
        })
      })

      it("concurrent confirms apply once; expired requests cannot be confirmed", async () => {
        const a = await request({ actor_type: "admin", actor_id: OWNER })
        await backdate(a.id, 16)
        const results = await Promise.allSettled(
          Array.from({ length: 5 }, () =>
            service.confirmOwnApproval(
              a.id,
              { phrase: "APPROVE LAUNCH" },
              as(OWNER),
              users
            )
          )
        )
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
        const b = await request({ actor_type: "admin", actor_id: OWNER })
        await sql(
          `update "approval" set "requested_at" = now() - interval '2 days', "expires_at" = now() - interval '1 minute' where "id" = ?`,
          [b.id]
        )
        expect(
          await failure(
            service.confirmOwnApproval(
              b.id,
              { phrase: "APPROVE LAUNCH" },
              as(OWNER),
              users
            )
          )
        ).toMatchObject({ code: "approval_expired", status: 409 })
      })
    })
  },
})
