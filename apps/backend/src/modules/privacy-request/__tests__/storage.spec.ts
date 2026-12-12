import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import IntakeContact from "../models/intake-contact"
import PrivacyRequest from "../models/privacy-request"
import PrivacyRequestEvent from "../models/privacy-request-event"
import RetentionRun from "../models/retention-run"
import PrivacyRequestModuleService from "../service"
import { ERASURE_RETENTION_NOTE, RETENTION_NOTE } from "../rules"
import { Migration20261211182507 } from "../migrations/Migration20261211182507"

jest.setTimeout(120000)

/**
 * AG-010-02 privacy_request module against Postgres: store isolation,
 * the request lifecycle, verification lock, export, erasure and correction
 * of contact data only, append-only history and concurrent decisions.
 * All data is synthetic.
 */

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number; message: string }
  }
  throw new Error("did not throw")
}
const admin = { type: "admin" as const, id: "user_1" }
const system = { type: "system" as const, id: "storefront_contact" }
const H1 = "a".repeat(64)
const H2 = "b".repeat(64)
const H3 = "c".repeat(64)

moduleIntegrationTestRunner<PrivacyRequestModuleService>({
  moduleName: "privacy_request",
  resolve: "./src/modules/privacy-request",
  moduleModels: [
    IntakeContact,
    PrivacyRequest,
    PrivacyRequestEvent,
    RetentionRun,
  ],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params) as Promise<any[]>
    let n = 0
    const contact = (store = "sc_a", hash = H1, email = "guest@example.test") =>
      service.recordContact(store, {
        case_id: `scase_${++n}`,
        email,
        email_hash: hash,
        language: "en",
      })
    const request = async (
      kind: "access" | "deletion" | "correction",
      store = "sc_a",
      hash = H1
    ) => {
      const c = await contact(store, hash)
      return service.createRequest(store, { kind, contact_id: c.id }, system)
    }
    const verified = async (
      kind: "access" | "deletion" | "correction",
      store = "sc_a",
      hash = H1
    ) => {
      const r = await request(kind, store, hash)
      return service.recordVerification(
        store,
        r.id,
        { verified: true, order_id: "order_1", email_hash: hash },
        system
      )
    }
    const started = async (
      kind: "access" | "deletion" | "correction",
      store = "sc_a",
      hash = H1
    ) =>
      service.startRequest(store, (await verified(kind, store, hash)).id, admin)

    it("generated writers and unscoped readers are disabled", async () => {
      for (const name of [
        "createIntakeContacts",
        "updatePrivacyRequests",
        "deletePrivacyRequestEvents",
        "softDeleteIntakeContacts",
        "restorePrivacyRequests",
        "listIntakeContacts",
        "listAndCountPrivacyRequests",
        "retrievePrivacyRequest",
      ]) {
        const e = await failure((service as any)[name]({}))
        expect([403]).toContain(e.status)
      }
    })

    it("records one contact per case and the acknowledgement outcome once", async () => {
      const c = await contact()
      expect(c).toMatchObject({
        ack_status: "pending",
        email: "guest@example.test",
      })
      const dup = await failure(
        service.recordContact("sc_a", {
          case_id: c.case_id,
          email: "x@example.test",
          email_hash: H2,
          language: "nl",
        })
      )
      expect(dup).toMatchObject({ code: "contact_exists", status: 409 })
      const done = await service.setAckOutcome("sc_a", c.id, {
        status: "not_sent",
        reason: "governance_denied",
      })
      expect(done).toMatchObject({
        ack_status: "not_sent",
        ack_reason: "governance_denied",
      })
      expect(
        (
          await failure(
            service.setAckOutcome("sc_a", c.id, {
              status: "sent",
              reason: "sent",
            })
          )
        ).code
      ).toBe("ack_already_recorded")
      expect(
        (
          await failure(
            service.setAckOutcome("sc_b", c.id, {
              status: "sent",
              reason: "sent",
            })
          )
        ).status
      ).toBe(404)
      expect(
        (
          await failure(
            service.setAckOutcome("sc_a", c.id, {
              status: "sent",
              reason: "Bad Reason",
            })
          )
        ).status
      ).toBe(400)
      for (const bad of [
        { case_id: "c 1", email: "a@b.test", email_hash: H1, language: "en" },
        { case_id: "c1", email: "nope", email_hash: H1, language: "en" },
        {
          case_id: "c1",
          email: "a@b.test",
          email_hash: "short",
          language: "en",
        },
        { case_id: "c1", email: "a@b.test", email_hash: H1, language: "fr" },
      ])
        expect(
          (await failure(service.recordContact("sc_a", bad as any))).status
        ).toBe(400)
    })

    it("creates a request due 30 days after receipt, visible only in its store", async () => {
      const c = await contact()
      const now = new Date("2026-12-11T09:00:00Z")
      const r = await service.createRequest(
        "sc_a",
        {
          kind: "access",
          contact_id: c.id,
          details: "  please list my data  ",
        },
        system,
        now
      )
      expect(r).toMatchObject({
        status: "received",
        identity_state: "none",
        case_id: c.case_id,
        language: "en",
        details: "please list my data",
      })
      expect(r.due_at.toISOString()).toBe("2027-01-10T09:00:00.000Z")
      const read = await service.getRequest(
        "sc_a",
        r.id,
        new Date("2027-02-01T00:00:00Z")
      )
      expect(read.overdue).toBe(true)
      expect(read.contact?.id).toBe(c.id)
      expect(read.events.map((e) => e.type)).toEqual(["received"])
      expect(read.events[0].data).toEqual({ kind: "access" })
      // Store isolation: invisible and immutable from store B.
      expect((await failure(service.getRequest("sc_b", r.id))).status).toBe(404)
      expect(
        (
          await failure(
            service.recordVerification(
              "sc_b",
              r.id,
              { verified: false },
              system
            )
          )
        ).status
      ).toBe(404)
      expect(
        (await failure(service.rejectRequest("sc_b", r.id, "duplicate", admin)))
          .status
      ).toBe(404)
      expect(
        (await service.listRequests("sc_b", {})).requests.map((x) => x.id)
      ).not.toContain(r.id)
      // A contact of another store cannot carry a request here.
      const other = await contact("sc_b")
      expect(
        (
          await failure(
            service.createRequest(
              "sc_a",
              { kind: "access", contact_id: other.id },
              system
            )
          )
        ).code
      ).toBe("contact_not_found")
      for (const bad of [
        { kind: "nope", contact_id: c.id },
        { kind: "access", contact_id: "bad id" },
        { kind: "access", contact_id: c.id, case_id: "bad id" },
        { kind: "access", contact_id: c.id, details: "x".repeat(5001) },
        { kind: "access", contact_id: c.id, details: 5 },
      ])
        expect(
          (await failure(service.createRequest("sc_a", bad as any, system)))
            .status
        ).toBe(400)
      expect(
        (
          await failure(
            service.createRequest(
              "sc_a",
              { kind: "access", contact_id: c.id },
              system,
              new Date("x")
            )
          )
        ).status
      ).toBe(400)
      expect(
        (
          await failure(
            service.createRequest(
              "sc_a",
              { kind: "access", contact_id: c.id },
              { type: "robot" } as any
            )
          )
        ).status
      ).toBe(400)
    })

    it("verifies only through a recorded order check and locks after three failures", async () => {
      const r = await request("access")
      for (let i = 1; i <= 3; i++) {
        const f = await service.recordVerification(
          "sc_a",
          r.id,
          { verified: false },
          system
        )
        expect(f).toMatchObject({
          identity_state: "failed",
          verification_failures: i,
          status: "received",
        })
      }
      expect(
        (
          await failure(
            service.recordVerification(
              "sc_a",
              r.id,
              { verified: true, order_id: "order_1", email_hash: H1 },
              system
            )
          )
        ).code
      ).toBe("verification_locked")
      // Without verification nothing can start; it can only be rejected.
      expect(
        (await failure(service.startRequest("sc_a", r.id, admin))).code
      ).toBe("invalid_transition")
      const rejected = await service.rejectRequest(
        "sc_a",
        r.id,
        "identity_not_verified",
        admin
      )
      expect(rejected).toMatchObject({
        status: "rejected",
        reject_reason: "identity_not_verified",
        decided_by: "user_1",
      })
      expect(
        (await failure(service.rejectRequest("sc_a", r.id, "duplicate", admin)))
          .code
      ).toBe("request_closed")
      expect(
        (
          await failure(
            service.recordVerification(
              "sc_a",
              r.id,
              { verified: false },
              system
            )
          )
        ).code
      ).toBe("request_closed")

      const v = await verified("deletion")
      expect(v).toMatchObject({
        status: "verified",
        identity_state: "verified_order_token",
        order_id: "order_1",
      })
      expect(
        (
          await failure(
            service.recordVerification(
              "sc_a",
              v.id,
              { verified: false },
              system
            )
          )
        ).code
      ).toBe("already_verified")
      expect(
        (
          await failure(
            service.recordVerification(
              "sc_a",
              (await request("access")).id,
              { verified: true, order_id: "bad id", email_hash: H1 },
              system
            )
          )
        ).status
      ).toBe(400)
    })

    it("a token verifies only for the order's own address (IR-W2-01 HIGH-1)", async () => {
      // Requester typed a victim's address (H2) but holds an order of H3.
      const victim = await contact("sc_a", H2, "victim@example.test")
      const r = await request("access", "sc_a", H2)
      const other = await service.recordVerification(
        "sc_a",
        r.id,
        { verified: true, order_id: "order_1", email_hash: H3 },
        system
      )
      expect(other).toMatchObject({
        status: "received",
        identity_state: "failed",
        verification_failures: 1,
        order_id: null,
      })
      // An order without an address never verifies either.
      const none = await service.recordVerification(
        "sc_a",
        r.id,
        { verified: true, order_id: "order_1", email_hash: null },
        system
      )
      expect(none.verification_failures).toBe(2)
      // The failure event does not say which part failed.
      const ev = (await service.getRequest("sc_a", r.id)).events.slice(-1)[0]
      expect(ev).toMatchObject({
        type: "identity_failed",
        data: { failures: 2 },
      })
      expect(
        (
          await failure(
            service.recordVerification(
              "sc_a",
              r.id,
              { verified: true, order_id: "order_1", email_hash: "nothex" },
              system
            )
          )
        ).status
      ).toBe(400)
      // So no export, deletion or correction can reach the victim's rows.
      for (const p of [
        service.exportContacts("sc_a", r.id, admin),
        service.completeRequest(
          "sc_a",
          r.id,
          { resolution: "export_provided" },
          admin
        ),
      ])
        expect((await failure(p)).status).toBe(409)
      for (const kind of ["deletion", "correction"] as const) {
        const d = await request(kind, "sc_a", H2)
        await service.recordVerification(
          "sc_a",
          d.id,
          { verified: true, order_id: "order_1", email_hash: H3 },
          system
        )
        expect(
          (await failure(service.startRequest("sc_a", d.id, admin))).code
        ).toBe("invalid_transition")
      }
      const [row] = await sql(`select * from "intake_contact" where "id" = ?`, [
        victim.id,
      ])
      expect([row.email, row.email_hash]).toEqual(["victim@example.test", H2])
    })

    it("decisions need an admin actor", async () => {
      const v = await verified("access")
      // Thunks, so each call starts only when awaited: an eagerly created
      // rejected promise would be reported as unhandled before its turn.
      for (const call of [
        () => service.startRequest("sc_a", v.id, system),
        () =>
          service.rejectRequest("sc_a", v.id, "duplicate", {
            type: "agent",
            id: "a",
          }),
        () => service.exportContacts("sc_a", v.id, system),
        () =>
          service.completeRequest(
            "sc_a",
            v.id,
            { resolution: "export_provided" },
            system
          ),
      ])
        expect((await failure(call())).status).toBe(403)
      expect(
        (
          await failure(
            service.rejectRequest("sc_a", v.id, "nope" as any, admin)
          )
        ).status
      ).toBe(400)
    })

    it("access: export lists the requester's contacts in this store, then completes", async () => {
      const own = await contact("sc_a", H2, "same@example.test")
      await contact("sc_a", H3, "someone-else@example.test")
      await contact("sc_b", H2, "same@example.test")
      const v = await verified("access", "sc_a", H2)
      expect(
        (await failure(service.exportContacts("sc_a", v.id, admin))).code
      ).toBe("not_in_progress")
      await service.startRequest("sc_a", v.id, admin)
      expect(
        (
          await failure(
            service.completeRequest(
              "sc_a",
              v.id,
              { resolution: "export_provided" },
              admin
            )
          )
        ).code
      ).toBe("export_missing")
      const ex = await service.exportContacts("sc_a", v.id, admin)
      expect(ex.request.export_generated_at).toBeInstanceOf(Date)
      // Two contacts with hash H2 in store A (the earlier one and the request's own).
      expect(ex.contacts.map((c) => c.email)).toEqual([
        "same@example.test",
        "guest@example.test",
      ])
      expect(ex.contacts.map((c) => c.id)).toContain(own.id)
      expect(
        (
          await failure(
            service.completeRequest(
              "sc_a",
              v.id,
              { resolution: "contact_data_erased" },
              admin
            )
          )
        ).status
      ).toBe(400)
      const done = await service.completeRequest(
        "sc_a",
        v.id,
        { resolution: "export_provided" },
        admin
      )
      expect(done).toMatchObject({
        status: "completed",
        resolution: "export_provided",
        retention_note: RETENTION_NOTE,
      })
      const events = (await service.getRequest("sc_a", v.id)).events
      expect(events.map((e) => e.type)).toEqual([
        "received",
        "identity_verified",
        "started",
        "export_generated",
        "completed",
      ])
      // History holds counts and codes only.
      expect(JSON.stringify(events)).not.toContain("@example.test")
    })

    it("deletion: erases contact data only, in this store only", async () => {
      const keep = await contact("sc_b", H3, "erase-me@example.test")
      const earlier = await contact("sc_a", H3, "erase-me@example.test")
      const s = await started("deletion", "sc_a", H3)
      // SEC-W2-05: the cases to redact first are the requester's in this store.
      const [own] = await sql(
        `select "case_id" from "intake_contact" where "id" = ?`,
        [s.contact_id]
      )
      const targets = await service.erasureTargets("sc_a", s.id, admin)
      expect(targets).toEqual({
        case_ids: [earlier.case_id, own.case_id].sort(),
        // the request's own contact was recorded under the same hash
        emails: ["erase-me@example.test", "guest@example.test"],
      })
      expect(
        (await failure(service.erasureTargets("sc_b", s.id, admin))).status
      ).toBe(404)
      expect(
        (await failure(service.erasureTargets("sc_a", s.id, system))).status
      ).toBe(403)
      // IR-W2-50 F4: no completion without the redaction result.
      expect(
        (
          await failure(
            service.completeRequest(
              "sc_a",
              s.id,
              { resolution: "contact_data_erased" },
              admin
            )
          )
        ).status
      ).toBe(400)
      // IR-W2-50 F2: a contact that arrived after the redaction is refused.
      const late = await contact("sc_a", H3, "erase-me@example.test")
      expect(
        (
          await failure(
            service.completeRequest(
              "sc_a",
              s.id,
              {
                resolution: "contact_data_erased",
                erasure: { case_ids: targets.case_ids, messages_redacted: 0 },
              },
              admin
            )
          )
        ).code
      ).toBe("erasure_targets_changed")
      const again = await service.erasureTargets("sc_a", s.id, admin)
      expect(again.case_ids).toContain(late.case_id)
      const done = await service.completeRequest(
        "sc_a",
        s.id,
        {
          resolution: "contact_data_erased",
          erasure: { case_ids: again.case_ids, messages_redacted: 3 },
        },
        admin
      )
      expect(done.status).toBe("completed")
      expect(done.retention_note).toBe(ERASURE_RETENTION_NOTE)
      // Completed: no more targets are handed out.
      expect(
        (await failure(service.erasureTargets("sc_a", s.id, admin))).status
      ).toBe(409)
      const rows = await sql(
        `select * from "intake_contact" where "id" in (?, ?)`,
        [earlier.id, s.contact_id]
      )
      expect(rows).toHaveLength(2)
      for (const r of rows) {
        expect(r.email).toBeNull()
        expect(r.email_hash).toBeNull()
        expect(r.erased_at).not.toBeNull()
      }
      const [other] = await sql(
        `select * from "intake_contact" where "id" = ?`,
        [keep.id]
      )
      expect(other.email).toBe("erase-me@example.test")
      const ev = (await service.getRequest("sc_a", s.id)).events.slice(-1)[0]
      expect(ev.data).toEqual({
        resolution: "contact_data_erased",
        contacts_changed: 3,
        messages_redacted: 3,
      })
      // An erased contact cannot carry a new request.
      expect(
        (
          await failure(
            service.createRequest(
              "sc_a",
              { kind: "access", contact_id: earlier.id },
              system
            )
          )
        ).code
      ).toBe("contact_erased")
    })

    it("correction: replaces the stored address or records nothing to correct", async () => {
      const s = await started("correction", "sc_a", "d".repeat(64))
      expect(
        (
          await failure(
            service.completeRequest(
              "sc_a",
              s.id,
              { resolution: "corrected" },
              admin
            )
          )
        ).status
      ).toBe(400)
      const done = await service.completeRequest(
        "sc_a",
        s.id,
        {
          resolution: "corrected",
          corrected_email: "New@Example.test",
          corrected_email_hash: "e".repeat(64),
        },
        admin
      )
      expect(done.resolution).toBe("corrected")
      const [row] = await sql(`select * from "intake_contact" where "id" = ?`, [
        s.contact_id,
      ])
      expect([row.email, row.email_hash]).toEqual([
        "new@example.test",
        "e".repeat(64),
      ])
      const t = await started("correction", "sc_a", "f".repeat(64))
      expect(
        (
          await service.completeRequest(
            "sc_a",
            t.id,
            { resolution: "nothing_to_correct" },
            admin
          )
        ).resolution
      ).toBe("nothing_to_correct")
    })

    it("correction of an erased contact has nothing to correct", async () => {
      const s = await started("correction", "sc_a", "9".repeat(64))
      await sql(
        `update "intake_contact" set "deleted_at" = now() where "id" = ?`,
        [s.contact_id]
      )
      expect(
        (
          await failure(
            service.completeRequest(
              "sc_a",
              s.id,
              {
                resolution: "corrected",
                corrected_email: "n@example.test",
                corrected_email_hash: "1".repeat(64),
              },
              admin
            )
          )
        ).code
      ).toBe("nothing_to_correct")
      expect((await service.getRequest("sc_a", s.id)).contact).toBeNull()
    })

    it("lists by due date with status, kind and overdue filters", async () => {
      const store = "sc_list"
      const c1 = await contact(store, "1".repeat(64))
      const c2 = await contact(store, "2".repeat(64))
      const early = await service.createRequest(
        store,
        { kind: "access", contact_id: c1.id },
        system,
        new Date("2026-10-01T00:00:00Z")
      )
      const late = await service.createRequest(
        store,
        { kind: "deletion", contact_id: c2.id },
        system,
        new Date("2026-12-10T00:00:00Z")
      )
      const all = await service.listRequests(store, {})
      expect(all.requests.map((r) => r.id)).toEqual([early.id, late.id])
      expect(all.count).toBe(2)
      expect(
        (await service.listRequests(store, { kind: "deletion" })).requests.map(
          (r) => r.id
        )
      ).toEqual([late.id])
      const now = new Date("2026-12-11T00:00:00Z")
      expect(
        (
          await service.listRequests(store, { overdue: true }, {}, now)
        ).requests.map((r) => r.id)
      ).toEqual([early.id])
      await service.rejectRequest(store, early.id, "withdrawn", admin)
      expect(
        (await service.listRequests(store, { overdue: true }, {}, now)).count
      ).toBe(0)
      expect(
        (await service.listRequests(store, { status: "rejected" })).requests[0]
          .overdue
      ).toBe(false)
      expect(
        (
          await service.listRequests(store, {}, { limit: 1, offset: 1 })
        ).requests.map((r) => r.id)
      ).toEqual([late.id])
      expect(
        (await failure(service.listRequests(store, { status: "nope" as any })))
          .status
      ).toBe(400)
      expect(
        (await failure(service.listRequests(store, { kind: "nope" as any })))
          .status
      ).toBe(400)
      expect(
        (await failure(service.listRequests("bad store", {}))).status
      ).toBe(400)
      expect((await failure(service.getRequest("sc_a", "bad id"))).status).toBe(
        400
      )
    })

    it("history is append-only in the database", async () => {
      const m = new Migration20261211182507({} as never, {} as never)
      await m.up()
      for (const q of (m.getQueries() as unknown as string[]).filter((q) =>
        /trigger|function/i.test(q)
      ))
        await sql(q)
      const r = await request("access")
      await expect(
        sql(
          `update "privacy_request_event" set "type" = 'x' where "request_id" = ?`,
          [r.id]
        )
      ).rejects.toThrow(/append-only/)
      await expect(
        sql(`delete from "privacy_request_event" where "request_id" = ?`, [
          r.id,
        ])
      ).rejects.toThrow(/append-only/)
      await expect(sql(`truncate "privacy_request_event"`)).rejects.toThrow(
        /append-only/
      )
    })

    it("concurrent decisions: exactly one wins", async () => {
      const s = await started("deletion", "sc_a", "7".repeat(64))
      const t = await service.erasureTargets("sc_a", s.id, admin)
      const erasure = { case_ids: t.case_ids, messages_redacted: 0 }
      const results = await Promise.allSettled([
        service.completeRequest(
          "sc_a",
          s.id,
          { resolution: "contact_data_erased", erasure },
          admin
        ),
        service.rejectRequest("sc_a", s.id, "duplicate", admin),
        service.completeRequest(
          "sc_a",
          s.id,
          { resolution: "contact_data_erased", erasure },
          admin
        ),
      ])
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
      const decided = (await service.getRequest("sc_a", s.id)).events.filter(
        (e) => ["completed", "rejected"].includes(e.type)
      )
      expect(decided).toHaveLength(1)
    })

    describe("retention sweep and export listing", () => {
      beforeEach(async () => {
        await sql(
          `create table if not exists "support_case" ("id" text primary key, "status" text, "deleted_at" timestamptz)`
        )
      })
      const pol = { contact_email_days: 365, privacy_details_days: 365 }
      const old = (id: string, ts = "2020-01-01") =>
        sql(`update "intake_contact" set "created_at" = ? where "id" = ?`, [
          ts,
          id,
        ])

      it("erases old contact addresses, keeps recent ones and ones with an open request", async () => {
        const gone = await contact("sc_a", H1)
        const recent = await contact("sc_a", H2)
        const open = await request("access", "sc_a", H3)
        await old(gone.id)
        await old(open.contact_id)
        const r = await service.purgeExpired(new Date(), pol)
        expect(r.contacts_erased).toBe(1)
        const rows = await sql(
          `select "id", "email", "email_hash", "erased_at" from "intake_contact" where "id" in (?, ?, ?)`,
          [gone.id, recent.id, open.contact_id]
        )
        const by = (id: string) => rows.find((x: any) => x.id === id)
        expect(by(gone.id)).toMatchObject({ email: null, email_hash: null })
        expect(by(gone.id).erased_at).not.toBeNull()
        expect(by(recent.id).email).not.toBeNull()
        expect(by(open.contact_id).email).not.toBeNull()
        // idempotent
        expect(
          (await service.purgeExpired(new Date(), pol)).contacts_erased
        ).toBe(0)
      })

      it("clears the details of long-decided requests only", async () => {
        const c1 = await contact("sc_a", H1)
        const done = await service.createRequest(
          "sc_a",
          { kind: "correction", contact_id: c1.id, details: "my name is X" },
          system
        )
        await service.rejectRequest("sc_a", done.id, "duplicate", admin)
        const c2 = await contact("sc_a", H2)
        const live = await service.createRequest(
          "sc_a",
          { kind: "correction", contact_id: c2.id, details: "keep me" },
          system
        )
        await sql(
          `update "privacy_request" set "decided_at" = '2020-01-01' where "id" = ?`,
          [done.id]
        )
        const r = await service.purgeExpired(new Date(), pol)
        expect(r.privacy_details_cleared).toBeGreaterThanOrEqual(1)
        const rows = await sql(
          `select "id", "details" from "privacy_request" where "id" in (?, ?)`,
          [done.id, live.id]
        )
        expect(rows.find((x: any) => x.id === done.id).details).toBeNull()
        expect(rows.find((x: any) => x.id === live.id).details).toBe("keep me")
      })

      it("keeps contacts of open support cases and of any contact sharing an open request's address", async () => {
        const live = await contact("sc_a", H1)
        const done = await contact("sc_a", H2)
        await sql(
          `insert into "support_case" values (?, 'waiting_customer', null), (?, 'closed', null)`,
          [live.case_id, done.case_id]
        )
        const a = await contact("sc_a", H3)
        const b = await contact("sc_a", H3) // same address, other contact
        await request("access", "sc_a", H3) // open request about a third contact with H3
        for (const c of [live, done, a, b]) await old(c.id)
        const r = await service.purgeExpired(new Date(), pol)
        expect(r.contacts_erased).toBe(1)
        const rows = await sql(
          `select "id", "email" from "intake_contact" where "id" in (?, ?, ?, ?)`,
          [live.id, done.id, a.id, b.id]
        )
        const email = (id: string) => rows.find((x: any) => x.id === id).email
        expect(email(done.id)).toBeNull()
        for (const id of [live.id, a.id, b.id]) expect(email(id)).not.toBeNull()
      })

      it("works in batches and dry mode deletes nothing; rejects a bad policy", async () => {
        const cs: string[] = []
        for (let i = 0; i < 5; i++) {
          const c = await contact("sc_a", H1)
          await old(c.id)
          cs.push(c.id)
        }
        const dry = await service.purgeExpired(new Date(), pol, { dry: true })
        expect(dry.contacts_erased).toBeGreaterThanOrEqual(5)
        expect(
          (
            await sql(
              `select 1 from "intake_contact" where "id" in (?) and "email" is not null`,
              [cs]
            )
          ).length
        ).toBe(5)
        const r = await service.purgeExpired(new Date(), pol, { batch: 2 })
        expect(r.contacts_erased).toBeGreaterThanOrEqual(5)
        expect(
          (
            await sql(
              `select 1 from "intake_contact" where "id" in (?) and "email" is not null`,
              [cs]
            )
          ).length
        ).toBe(0)
        await expect(
          service.purgeExpired(new Date(), { ...pol, contact_email_days: 0 })
        ).rejects.toThrow("retention_policy_invalid")
      })

      it("lists case ids with open requests and writes counts-only audit rows", async () => {
        const r = await request("access", "sc_a", H2)
        expect(await service.openRequestCaseIds()).toContain(r.case_id)
        await service.recordRetentionRun({
          mode: "dry",
          contacts_erased: 3,
          support_messages_redacted: 2,
          privacy_details_cleared: 1,
          failed_steps: 0,
        })
        const rows = await sql(`select * from "retention_run"`)
        expect(rows[rows.length - 1]).toMatchObject({
          mode: "dry",
          contacts_erased: 3,
        })
      })

      it("lists the requester's requests, scoped to the store", async () => {
        const r = await request("access", "sc_a", H1)
        const list = await service.exportRequests("sc_a", [r.contact_id])
        expect(list.map((x) => x.id)).toEqual([r.id])
        expect(await service.exportRequests("sc_b", [r.contact_id])).toEqual([])
        expect(await service.exportRequests("sc_a", [])).toEqual([])
      })
    })
  },
})
