import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { Migration20261211165018 } from "../migrations/Migration20261211165018"
import KnowledgeItem from "../models/knowledge-item"
import SupportCase from "../models/support-case"
import SupportCaseEvent from "../models/support-case-event"
import SupportMessage from "../models/support-message"
import type SupportModuleService from "../service"
import { REDACTED_BODY, type SupportActor } from "../service"

jest.setTimeout(120000)

const A = "sc_store_a"
const B = "sc_store_b"
const admin: SupportActor = { type: "admin", id: "user_1" }
const system: SupportActor = { type: "system", id: "support-classifier" }
const cls = {
  category: "order_status" as const,
  urgency: "normal" as const,
  signals: [] as never[],
  confidence: "high" as const,
  classifier_version: "support-classifier-v1",
}
const draft = (template_id = "tpl_order_status_en_v1") => ({
  body: "Hello,\n\nThank you.",
  template_id,
  evidence_refs: [] as string[],
  tools_used: [{ tool: "knowledge.lookup" as const, ref: "order_status_help" }],
})
const knowledge = (over: Record<string, unknown> = {}) => ({
  key: "return_policy",
  store_id: A as string | null,
  market: null,
  language: "en" as const,
  body: "You can return unused items within 14 days.",
  source: "policy-doc-v1",
  owner: "support-lead",
  effective_from: new Date("2026-01-01T00:00:00Z"),
  ...over,
})

moduleIntegrationTestRunner<SupportModuleService>({
  moduleName: "support",
  resolve: "./src/modules/support",
  moduleModels: [SupportCase, SupportMessage, SupportCaseEvent, KnowledgeItem],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params) as Promise<any[]>
    const newCase = (store = A) =>
      service.createCase(
        store,
        {
          market: "nl",
          language: "en",
          channel: "email",
          body: "Where is my order?",
        },
        admin
      )

    describe("cases", () => {
      it("creates a case with its inbound message and history", async () => {
        const c = await newCase()
        expect(c).toMatchObject({
          store_id: A,
          status: "new",
          identity_state: "none",
          order_id: null,
          priority: "normal",
          category: null,
        })
        const full = await service.getCase(A, c.id)
        expect(full.messages.map((m) => [m.direction, m.body])).toEqual([
          ["inbound", "Where is my order?"],
        ])
        expect(full.events.map((e) => e.type)).toEqual([
          "created",
          "message_added",
        ])
        // The history holds ids and codes, never the message text.
        expect(JSON.stringify(full.events)).not.toContain("Where is my order")
      })

      it("isolates stores: a case of store A is invisible and immutable from store B", async () => {
        const c = await newCase(A)
        await newCase(B)
        await expect(service.getCase(B, c.id)).rejects.toMatchObject({
          code: "case_not_found",
          status: 404,
        })
        await expect(
          service.addInternalNote(B, c.id, "x", admin)
        ).rejects.toMatchObject({ status: 404 })
        await expect(
          service.recordClassification(B, c.id, cls, [], system)
        ).rejects.toMatchObject({ status: 404 })
        await expect(
          service.recordIdentity(
            B,
            c.id,
            { verified: true, order_id: "order_1" },
            admin
          )
        ).rejects.toMatchObject({ status: 404 })
        await expect(
          service.escalateCase(B, c.id, ["manual_review"], admin)
        ).rejects.toMatchObject({ status: 404 })
        await expect(
          service.addDraft(B, c.id, draft(), [], admin)
        ).rejects.toMatchObject({ status: 404 })
        const { message } = await service.addDraft(A, c.id, draft(), [], admin)
        await expect(
          service.approveDraft(B, c.id, message.id, "user_1")
        ).rejects.toMatchObject({ status: 404 })
        await expect(
          service.rejectDraft(B, c.id, message.id, "inaccurate", "user_1")
        ).rejects.toMatchObject({ status: 404 })
        expect(
          (await service.listCases(A)).cases.map((x) => x.store_id)
        ).toEqual([A])
        expect((await service.listCases(B)).count).toBe(1)
        expect((await service.getCase(A, c.id)).status).toBe("new")
      })

      it("filters and pages the list", async () => {
        const c1 = await newCase()
        await newCase()
        await service.recordClassification(A, c1.id, cls, [], system)
        expect(
          (await service.listCases(A, { status: "open" })).cases.map(
            (c) => c.id
          )
        ).toEqual([c1.id])
        expect(
          (
            await service.listCases(A, {
              category: "order_status",
              priority: "normal",
            })
          ).count
        ).toBe(1)
        expect(
          (await service.listCases(A, {}, { limit: 1 })).cases
        ).toHaveLength(1)
        await expect(
          service.listCases(A, { status: "bogus" as never })
        ).rejects.toMatchObject({ status: 400 })
      })

      it("validates input", async () => {
        await expect(
          service.createCase(
            A,
            { language: "fr" as never, channel: "email", body: "x" },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.createCase(
            A,
            { language: "en", channel: "email", body: " " },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.createCase(
            A,
            { language: "en", channel: "email", body: "x".repeat(10_001) },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.createCase(
            A,
            { language: "en", channel: "email", body: "x", market: "NLD" },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.createCase(
            "bad store!",
            { language: "en", channel: "email", body: "x" },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.createCase(
            A,
            { language: "en", channel: "email", body: "x" },
            { type: "robot" } as never
          )
        ).rejects.toMatchObject({ status: 400 })
      })

      it("adds notes and inbound messages; an inbound message reopens a waiting case; a closed case refuses", async () => {
        const c = await newCase()
        const note = await service.addInternalNote(
          A,
          c.id,
          "Checked with warehouse.",
          admin
        )
        expect(note.direction).toBe("internal_note")
        await sql(
          `update "support_case" set "status" = 'waiting_customer' where "id" = ?`,
          [c.id]
        )
        await service.addInboundMessage(A, c.id, "Any news?", system)
        expect((await service.getCase(A, c.id)).status).toBe("open")
        await sql(
          `update "support_case" set "status" = 'closed' where "id" = ?`,
          [c.id]
        )
        await expect(
          service.addInternalNote(A, c.id, "late", admin)
        ).rejects.toMatchObject({ code: "case_closed", status: 409 })
        await expect(
          service.recordClassification(A, c.id, cls, [], system)
        ).rejects.toMatchObject({ status: 409 })
        await expect(
          service.escalateCase(A, c.id, ["manual_review"], admin)
        ).rejects.toMatchObject({ status: 409 })
        await expect(
          service.recordIdentity(A, c.id, { verified: false }, admin)
        ).rejects.toMatchObject({ status: 409 })
        await expect(
          service.addDraft(A, c.id, draft(), [], admin)
        ).rejects.toMatchObject({ status: 409 })
        const { text } = await service.inboundText(A, c.id)
        expect(text).toBe("Where is my order?\nAny news?")
      })

      it("refuses the generated writers", async () => {
        await expect(
          (service as any).createSupportCases({ store_id: A })
        ).rejects.toMatchObject({ code: "write_forbidden" })
        await expect(
          (service as any).updateSupportMessages({ id: "x" })
        ).rejects.toMatchObject({ code: "write_forbidden" })
        await expect(
          (service as any).deleteSupportCaseEvents("x")
        ).rejects.toMatchObject({ code: "write_forbidden" })
        await expect(
          (service as any).createKnowledgeItems({})
        ).rejects.toMatchObject({ code: "write_forbidden" })
      })
    })

    describe("classification and escalation", () => {
      it("stores the classification, opens the case and escalates with reasons", async () => {
        const c = await newCase()
        const after = await service.recordClassification(
          A,
          c.id,
          {
            ...cls,
            category: "complaint",
            urgency: "high",
            signals: ["complaint"] as never,
          },
          ["complaint"],
          system
        )
        expect(after).toMatchObject({
          category: "complaint",
          priority: "high",
          status: "escalated",
          escalation_reasons: ["complaint"],
          signals: ["complaint"],
          confidence: "high",
        })
        const again = await service.escalateCase(
          A,
          c.id,
          ["complaint", "manual_review"],
          admin
        )
        expect(again.escalation_reasons).toEqual(["complaint", "manual_review"])
        // Nothing new: no extra event.
        await service.escalateCase(A, c.id, ["manual_review"], admin)
        const types = (await service.getCase(A, c.id)).events.map((e) => e.type)
        expect(types.filter((t) => t === "escalated")).toHaveLength(2)
        await expect(
          service.escalateCase(A, c.id, [], admin)
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.escalateCase(A, c.id, ["because" as never], admin)
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.recordClassification(
            A,
            c.id,
            { ...cls, signals: ["evil"] as never },
            [],
            system
          )
        ).rejects.toMatchObject({ status: 400 })
      })
    })

    describe("identity (5.2)", () => {
      it("sets order_id only from a verified result; the third failure escalates", async () => {
        const c = await newCase()
        let r = await service.recordIdentity(
          A,
          c.id,
          { verified: false },
          admin
        )
        expect(r).toMatchObject({
          identity_state: "failed",
          identity_failures: 1,
          order_id: null,
          status: "new",
        })
        r = await service.recordIdentity(A, c.id, { verified: false }, admin)
        expect(r.status).toBe("new")
        r = await service.recordIdentity(A, c.id, { verified: false }, admin)
        expect(r).toMatchObject({
          identity_failures: 3,
          status: "escalated",
          escalation_reasons: ["identity_uncertain"],
        })
        const v = await newCase()
        const ok = await service.recordIdentity(
          A,
          v.id,
          { verified: true, order_id: "order_123" },
          admin
        )
        expect(ok).toMatchObject({
          identity_state: "verified_order_token",
          order_id: "order_123",
        })
        // A later failure counts but does not undo the verification.
        const later = await service.recordIdentity(
          A,
          v.id,
          { verified: false },
          admin
        )
        expect(later).toMatchObject({
          identity_state: "verified_order_token",
          identity_failures: 1,
        })
        await expect(
          service.recordIdentity(
            A,
            v.id,
            { verified: true, order_id: "bad id!" },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
      })
    })

    describe("drafts", () => {
      it("stores a draft, approves it once, refuses a second decision", async () => {
        const c = await newCase()
        const { message } = await service.addDraft(A, c.id, draft(), [], admin)
        expect(message).toMatchObject({
          direction: "outbound_draft",
          template_id: "tpl_order_status_en_v1",
          evidence_refs: [],
        })
        const approved = await service.approveDraft(
          A,
          c.id,
          message.id,
          "user_9"
        )
        expect(approved).toMatchObject({
          direction: "outbound_approved",
          approved_by: "user_9",
        })
        await expect(
          service.approveDraft(A, c.id, message.id, "user_9")
        ).rejects.toMatchObject({ code: "draft_already_decided", status: 409 })
        await expect(
          service.rejectDraft(A, c.id, message.id, "inaccurate", "user_9")
        ).rejects.toMatchObject({ status: 409 })
        const ctx = await service.draftContext(A, c.id)
        expect(ctx).toMatchObject({
          rejected_drafts: 0,
          template_ids: ["tpl_order_status_en_v1"],
        })
      })

      it("refuses approval by the author of the draft (four eyes)", async () => {
        const c = await newCase()
        const { message } = await service.addDraft(A, c.id, draft(), [], admin)
        await expect(
          service.approveDraft(A, c.id, message.id, admin.id)
        ).rejects.toMatchObject({ code: "self_approval", status: 403 })
        await expect(
          service.approveDraft(A, c.id, message.id, "user_9")
        ).resolves.toMatchObject({ direction: "outbound_approved" })
      })

      it("lets the author self-confirm only after the cooling-off (B168-04b)", async () => {
        const c = await newCase()
        const { message } = await service.addDraft(A, c.id, draft(), [], admin)
        await expect(
          service.approveDraft(A, c.id, message.id, admin.id, {
            self_confirmed: true,
          })
        ).rejects.toMatchObject({ code: "cooling_off_active", status: 409 })
        await sql(
          `update "support_message" set "created_at" = now() - interval '11 minutes' where "id" = ?`,
          [message.id]
        )
        await expect(
          service.approveDraft(A, c.id, message.id, admin.id, {
            self_confirmed: true,
          })
        ).resolves.toMatchObject({
          direction: "outbound_approved",
          approved_by: admin.id,
        })
        const events = await sql(
          `select "data" from "support_case_event" where "case_id" = ? and "type" = 'draft_approved'`,
          [c.id]
        )
        expect(events[0].data).toMatchObject({
          message_id: message.id,
          self_confirmed: true,
        })
      })

      it("B183-08: author self-confirm resists replay, races, a rejected draft and a cooling-off switched off", async () => {
        const saved = process.env.AC_SELF_CONFIRM_COOLING_MINUTES
        try {
          const c = await newCase()
          // cooling-off cannot be turned off: "0" or junk still means >= 1 minute
          const fresh = (await service.addDraft(A, c.id, draft(), [], admin))
            .message
          for (const v of ["0", "-1", "off"]) {
            process.env.AC_SELF_CONFIRM_COOLING_MINUTES = v
            await expect(
              service.approveDraft(A, c.id, fresh.id, admin.id, {
                self_confirmed: true,
              })
            ).rejects.toMatchObject({ code: "cooling_off_active", status: 409 })
          }
          delete process.env.AC_SELF_CONFIRM_COOLING_MINUTES
          // concurrent self-confirms: exactly one wins, then replay is refused
          const { message } = await service.addDraft(
            A,
            c.id,
            draft(),
            [],
            admin
          )
          await sql(
            `update "support_message" set "created_at" = now() - interval '11 minutes' where "id" = ?`,
            [message.id]
          )
          const results = await Promise.allSettled(
            Array.from({ length: 4 }, () =>
              service.approveDraft(A, c.id, message.id, admin.id, {
                self_confirmed: true,
              })
            )
          )
          expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(
            1
          )
          await expect(
            service.approveDraft(A, c.id, message.id, admin.id, {
              self_confirmed: true,
            })
          ).rejects.toMatchObject({ status: 409 })
          const approved = await sql(
            `select count(*)::int as n from "support_case_event" where "case_id" = ? and "type" = 'draft_approved'`,
            [c.id]
          )
          expect(approved[0].n).toBe(1)
          // a rejected draft cannot be self-confirmed afterwards
          const rejected = (await service.addDraft(A, c.id, draft(), [], admin))
            .message
          await service.rejectDraft(
            A,
            c.id,
            rejected.id,
            "inaccurate",
            "user_2"
          )
          await sql(
            `update "support_message" set "created_at" = now() - interval '11 minutes' where "id" = ?`,
            [rejected.id]
          )
          await expect(
            service.approveDraft(A, c.id, rejected.id, admin.id, {
              self_confirmed: true,
            })
          ).rejects.toMatchObject({ status: 409 })
          // a system draft is decided in one step; its "author" is not a user
          const sys = (await service.addDraft(A, c.id, draft(), [], system))
            .message
          await expect(
            service.approveDraft(A, c.id, sys.id, admin.id)
          ).resolves.toMatchObject({ direction: "outbound_approved" })
        } finally {
          if (saved === undefined)
            delete process.env.AC_SELF_CONFIRM_COOLING_MINUTES
          else process.env.AC_SELF_CONFIRM_COOLING_MINUTES = saved
        }
      })

      it("refuses approving a note, an inbound message or an unknown id", async () => {
        const c = await newCase()
        const note = await service.addInternalNote(A, c.id, "n", admin)
        await expect(
          service.approveDraft(A, c.id, note.id, "user_9")
        ).rejects.toMatchObject({ code: "message_not_found", status: 404 })
        await expect(
          service.approveDraft(A, c.id, "smsg_missing", "user_9")
        ).rejects.toMatchObject({ status: 404 })
        const other = await newCase()
        const { message } = await service.addDraft(
          A,
          other.id,
          draft(),
          [],
          admin
        )
        await expect(
          service.approveDraft(A, c.id, message.id, "user_9")
        ).rejects.toMatchObject({ status: 404 })
      })

      it("the second rejected draft escalates with repeated_failure; a rejected draft cannot be approved", async () => {
        const c = await newCase()
        const d1 = (await service.addDraft(A, c.id, draft("t1"), [], admin))
          .message
        const r1 = await service.rejectDraft(
          A,
          c.id,
          d1.id,
          "inaccurate",
          "user_1"
        )
        expect(r1.case.status).toBe("new")
        expect(r1.message.reject_reason).toBe("inaccurate")
        await expect(
          service.approveDraft(A, c.id, d1.id, "user_9")
        ).rejects.toMatchObject({ code: "draft_already_decided" })
        const d2 = (await service.addDraft(A, c.id, draft("t2"), [], admin))
          .message
        const r2 = await service.rejectDraft(
          A,
          c.id,
          d2.id,
          "wrong_tone",
          "user_1"
        )
        expect(r2.case).toMatchObject({
          status: "escalated",
          escalation_reasons: ["repeated_failure"],
        })
        await expect(
          service.rejectDraft(A, c.id, d2.id, "bogus" as never, "user_1")
        ).rejects.toMatchObject({ status: 400 })
        expect((await service.draftContext(A, c.id)).rejected_drafts).toBe(2)
      })

      it("escalates with the reasons passed alongside a draft", async () => {
        const c = await newCase()
        const { case: after } = await service.addDraft(
          A,
          c.id,
          draft(),
          ["conflicting_knowledge"],
          system
        )
        expect(after).toMatchObject({
          status: "escalated",
          escalation_reasons: ["conflicting_knowledge"],
        })
        await expect(
          service.addDraft(
            A,
            c.id,
            { ...draft(), evidence_refs: "x" as never },
            [],
            system
          )
        ).rejects.toMatchObject({ status: 400 })
      })

      it("lets exactly one of two concurrent approvals win", async () => {
        const c = await newCase()
        const { message } = await service.addDraft(A, c.id, draft(), [], admin)
        const results = await Promise.allSettled([
          service.approveDraft(A, c.id, message.id, "user_9"),
          service.approveDraft(A, c.id, message.id, "user_2"),
          service.rejectDraft(A, c.id, message.id, "other", "user_3"),
        ])
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
      })
    })

    describe("knowledge (5.3)", () => {
      it("versions per scope, approves and retires, admin decisions recorded", async () => {
        const v1 = await service.createKnowledgeDraft(knowledge())
        const v2 = await service.createKnowledgeDraft(
          knowledge({ body: "Updated." })
        )
        const global = await service.createKnowledgeDraft(
          knowledge({ store_id: null })
        )
        const market = await service.createKnowledgeDraft(
          knowledge({ market: "nl" })
        )
        expect([
          v1.version,
          v2.version,
          global.version,
          market.version,
        ]).toEqual([1, 2, 1, 1])
        expect(v1.status).toBe("draft")
        const ap = await service.approveKnowledge(A, v1.id, "user_1")
        expect(ap).toMatchObject({ status: "approved", approved_by: "user_1" })
        await expect(
          service.approveKnowledge(A, v1.id, "user_1")
        ).rejects.toMatchObject({
          code: "knowledge_state_conflict",
          status: 409,
        })
        const rt = await service.retireKnowledge(A, v1.id, "user_2")
        expect(rt).toMatchObject({ status: "retired", retired_by: "user_2" })
        await expect(
          service.retireKnowledge(A, v1.id, "user_2")
        ).rejects.toMatchObject({ status: 409 })
        await expect(
          service.approveKnowledge(A, v1.id, "user_2")
        ).rejects.toMatchObject({ status: 409 })
        await service.approveKnowledge(A, global.id, "user_1")
        expect(
          (await service.approvedKnowledge(A, "en")).map((k) => k.id)
        ).toEqual([global.id])
        expect(await service.approvedKnowledge(A, "de")).toEqual([])
      })

      it("isolates stores: items of store A are invisible and immutable from store B; all-store items are shared", async () => {
        const a = await service.createKnowledgeDraft(knowledge())
        const g = await service.createKnowledgeDraft(
          knowledge({ store_id: null, key: "shipping_policy" })
        )
        await expect(
          service.approveKnowledge(B, a.id, "user_1")
        ).rejects.toMatchObject({ code: "knowledge_not_found", status: 404 })
        await expect(
          service.retireKnowledge(B, a.id, "user_1")
        ).rejects.toMatchObject({ status: 404 })
        expect((await service.listKnowledge(B)).items.map((k) => k.id)).toEqual(
          [g.id]
        )
        expect((await service.listKnowledge(A)).count).toBe(2)
        expect(
          (
            await service.listKnowledge(A, {
              key: "return_policy",
              status: "draft",
              language: "en",
            })
          ).items.map((k) => k.id)
        ).toEqual([a.id])
        await service.approveKnowledge(B, g.id, "user_1")
        expect(
          (await service.approvedKnowledge(A, "en")).map((k) => k.id)
        ).toEqual([g.id])
        await expect(
          service.listKnowledge(A, { key: "Bad Key" })
        ).rejects.toMatchObject({ status: 400 })
      })

      it("validates items", async () => {
        await expect(
          service.createKnowledgeDraft(knowledge({ key: "Bad" }))
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.createKnowledgeDraft(knowledge({ effective_from: "nope" }))
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.createKnowledgeDraft(
            knowledge({ review_by: new Date("2025-01-01") })
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.createKnowledgeDraft(knowledge({ language: "fr" }))
        ).rejects.toMatchObject({ status: 400 })
        const ok = await service.createKnowledgeDraft(
          knowledge({
            review_by: "2027-01-01T00:00:00Z",
            effective_from: "2026-02-01T00:00:00Z",
          })
        )
        expect(ok.review_by?.toISOString()).toBe("2027-01-01T00:00:00.000Z")
      })

      it("gives concurrent drafts of one scope distinct versions", async () => {
        const made = await Promise.all(
          Array.from({ length: 8 }, () =>
            service.createKnowledgeDraft(knowledge({ store_id: null }))
          )
        )
        expect(made.map((m) => m.version).sort((x, y) => x - y)).toEqual([
          1, 2, 3, 4, 5, 6, 7, 8,
        ])
      })
    })

    describe("review fixes (IR of b886e09)", () => {
      it("L9: refuses the generated readers, which would ignore the store scope", async () => {
        for (const m of [
          "listSupportCases",
          "listAndCountSupportCases",
          "retrieveSupportCase",
          "listSupportMessages",
          "listKnowledgeItems",
          "retrieveKnowledgeItem",
          "listSupportCaseEvents",
        ])
          await expect((service as any)[m]({})).rejects.toMatchObject({
            code: "unscoped_read_forbidden",
            status: 403,
          })
      })

      it("M3: refuses knowledge with prohibited content at create and at approval", async () => {
        await expect(
          service.createKnowledgeDraft(
            knowledge({ body: "We will refund you in full." })
          )
        ).rejects.toMatchObject({ code: "knowledge_prohibited", status: 409 })
        const ok = await service.createKnowledgeDraft(
          knowledge({
            body: "Standard shipping costs €4.95. VAT NL123456789B01.",
          })
        )
        await sql(
          `update "knowledge_item" set "body" = 'Use voucher code SAVE10.' where "id" = ?`,
          [ok.id]
        )
        await expect(
          service.approveKnowledge(A, ok.id, "user_1")
        ).rejects.toMatchObject({ code: "knowledge_prohibited" })
      })

      it("L6: locks identity after the escalation and records re-verification to another order", async () => {
        const c = await newCase()
        for (let i = 0; i < 3; i++)
          await service.recordIdentity(A, c.id, { verified: false }, admin)
        await expect(
          service.recordIdentity(
            A,
            c.id,
            { verified: true, order_id: "order_1" },
            admin
          )
        ).rejects.toMatchObject({ code: "identity_locked", status: 409 })
        const v = await newCase()
        await service.recordIdentity(
          A,
          v.id,
          { verified: true, order_id: "order_1" },
          admin
        )
        const again = await service.recordIdentity(
          A,
          v.id,
          { verified: true, order_id: "order_2" },
          admin
        )
        expect(again.order_id).toBe("order_2")
        const events = (await service.getCase(A, v.id)).events
        expect(
          events
            .filter((e) => e.type.startsWith("identity_"))
            .map((e) => [e.type, e.data])
        ).toEqual([
          ["identity_verified", { order_id: "order_1" }],
          [
            "identity_reverified",
            { from_order_id: "order_1", order_id: "order_2" },
          ],
        ])
      })

      it("L7: a new inbound message clears the classification", async () => {
        const c = await newCase()
        await service.recordClassification(A, c.id, cls, [], system)
        await service.addInboundMessage(
          A,
          c.id,
          "Also, can I change the size?",
          system
        )
        const after = await service.getCase(A, c.id)
        expect(after).toMatchObject({
          category: null,
          confidence: null,
          status: "open",
        })
        expect(after.events.map((e) => e.type)).toContain(
          "reclassification_needed"
        )
        // A note does not.
        await service.recordClassification(A, c.id, cls, [], system)
        await service.addInternalNote(A, c.id, "n", admin)
        expect((await service.getCase(A, c.id)).category).toBe("order_status")
      })

      it("L8: approval refuses a closed case, retired or expired evidence, and order facts no longer verified", async () => {
        const item = await service.createKnowledgeDraft(knowledge())
        await service.approveKnowledge(A, item.id, "user_1")
        const ref = `knowledge:${item.id}:v1`
        const c = await newCase()
        const d1 = (
          await service.addDraft(
            A,
            c.id,
            { ...draft(), evidence_refs: [ref] },
            [],
            admin
          )
        ).message
        const d2 = (
          await service.addDraft(
            A,
            c.id,
            { ...draft("t2"), evidence_refs: ["order:order_9:status"] },
            [],
            admin
          )
        ).message
        await expect(
          service.approveDraft(A, c.id, d2.id, "user_9")
        ).rejects.toMatchObject({ code: "evidence_stale", status: 409 })
        await service.retireKnowledge(A, item.id, "user_1")
        await expect(
          service.approveDraft(A, c.id, d1.id, "user_9")
        ).rejects.toMatchObject({ code: "evidence_stale" })
        const item2 = await service.createKnowledgeDraft(
          knowledge({ key: "shipping_policy" })
        )
        await service.approveKnowledge(A, item2.id, "user_1")
        const d3 = (
          await service.addDraft(
            A,
            c.id,
            { ...draft("t3"), evidence_refs: [`knowledge:${item2.id}:v1`] },
            [],
            admin
          )
        ).message
        await sql(
          `update "knowledge_item" set "review_by" = now() - interval '1 minute' where "id" = ?`,
          [item2.id]
        )
        await expect(
          service.approveDraft(A, c.id, d3.id, "user_9")
        ).rejects.toMatchObject({ code: "evidence_stale" })
        await sql(
          `update "knowledge_item" set "review_by" = null where "id" = ?`,
          [item2.id]
        )
        await service.recordIdentity(
          A,
          c.id,
          { verified: true, order_id: "order_9" },
          admin
        )
        expect(
          (await service.approveDraft(A, c.id, d2.id, "user_9")).direction
        ).toBe("outbound_approved")
        await expect(
          service.approveDraft(A, c.id, d3.id, "user_9")
        ).resolves.toMatchObject({ direction: "outbound_approved" })
        const d4 = (await service.addDraft(A, c.id, draft("t4"), [], admin))
          .message
        await sql(
          `update "support_case" set "status" = 'closed' where "id" = ?`,
          [c.id]
        )
        await expect(
          service.approveDraft(A, c.id, d4.id, "user_9")
        ).rejects.toMatchObject({ code: "case_closed" })
        // F7: rejecting on a closed case is refused too.
        await expect(
          service.rejectDraft(A, c.id, d4.id, "other", "user_1")
        ).rejects.toMatchObject({ code: "case_closed", status: 409 })
      })

      it("SEC-0915-06: after the identity lock, order evidence is stale", async () => {
        const c = await newCase()
        await service.recordIdentity(
          A,
          c.id,
          { verified: true, order_id: "order_9" },
          admin
        )
        const d = (
          await service.addDraft(
            A,
            c.id,
            { ...draft(), evidence_refs: ["order:order_9:status"] },
            [],
            admin
          )
        ).message
        await service.escalateCase(A, c.id, ["identity_uncertain"], admin)
        await expect(
          service.approveDraft(A, c.id, d.id, "user_9")
        ).rejects.toMatchObject({ code: "evidence_stale", status: 409 })
      })

      it("redactInbound replaces inbound bodies only, records ids, and checks scope", async () => {
        const c = await newCase()
        const m2 = await service.addInboundMessage(
          A,
          c.id,
          "My phone is 0612345678",
          admin
        )
        await service.addInternalNote(A, c.id, "note stays", admin)
        // another store, an unknown id and a note id are refused, nothing changes
        await expect(
          service.redactInbound(B, c.id, null, admin)
        ).rejects.toMatchObject({ status: 404 })
        const note = (await service.getCase(A, c.id)).messages.find(
          (m) => m.direction === "internal_note"
        )!
        await expect(
          service.redactInbound(A, c.id, [m2.id, note.id], admin)
        ).rejects.toMatchObject({ code: "message_not_found" })
        await expect(
          service.redactInbound(A, c.id, [], admin)
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.redactInbound(A, c.id, null, { type: "agent", id: "a1" })
        ).rejects.toMatchObject({ code: "actor_forbidden", status: 403 })
        expect(
          (await service.getCase(A, c.id)).messages.find((m) => m.id === m2.id)!
            .body
        ).toBe("My phone is 0612345678")
        // one message, then all inbound messages, on a closed case too
        expect(await service.redactInbound(A, c.id, [m2.id], admin)).toEqual({
          redacted: 1,
          message_ids: [m2.id],
        })
        await sql(
          `update "support_case" set "status" = 'closed' where "id" = ?`,
          [c.id]
        )
        const all = await service.redactInbound(A, c.id, null, system)
        expect(all.redacted).toBe(2)
        const after = await service.getCase(A, c.id)
        for (const m of after.messages)
          expect(m.body).toBe(
            m.direction === "inbound" ? REDACTED_BODY : "note stays"
          )
        const ev = after.events.filter((e) => e.type === "inbound_redacted")
        expect(ev).toHaveLength(2)
        expect(JSON.stringify(ev)).not.toContain("0612345678")
      })

      it("eraseRequester redacts inbound and unapproved drafts of intake and sender-matched cases (IR-W2-50 F1/F3)", async () => {
        const viaForm = await newCase()
        const manual = await service.createCase(
          A,
          {
            market: "nl",
            language: "en",
            channel: "email",
            body: "Call me on 0687654321",
            sender_email: " Erase.Me@Example.test ",
          },
          admin
        )
        const otherStore = await service.createCase(
          B,
          {
            market: "nl",
            language: "en",
            channel: "email",
            body: "kept in store B",
            sender_email: "erase.me@example.test",
          },
          admin
        )
        const unrelated = await newCase()
        await service.addInternalNote(A, manual.id, "note stays", admin)
        const raw = (
          id: string,
          c: string,
          dir: string,
          body: string,
          del = false
        ) =>
          sql(
            `insert into "support_message" ("id", "case_id", "store_id", "direction", "body", "language", "created_by", "deleted_at")
             values (?, ?, ?, ?, ?, 'en', 'test', ${del ? "now()" : "null"})`,
            [id, c, A, dir, body]
          )
        await raw(
          "smsg_t_draft",
          manual.id,
          "outbound_draft",
          "You said 0687654321"
        )
        await raw(
          "smsg_t_appr",
          manual.id,
          "outbound_approved",
          "Dear Erik de Vries,\n\nWe will call you on +31 6 8765 4321 and ship to Kalverstraat 12a, 1012 NX Amsterdam. Copy to Erase.Me@Example.test.\n\nKind regards"
        )
        await raw(
          "smsg_t_appr_plain",
          manual.id,
          "outbound_approved",
          "approved stays"
        )
        await raw(
          "smsg_t_del",
          viaForm.id,
          "inbound",
          "deleted 0611111111",
          true
        )
        await expect(
          service.eraseRequester(
            A,
            { case_ids: [], emails: [] },
            {
              type: "agent",
              id: "a1",
            }
          )
        ).rejects.toMatchObject({ status: 403 })
        const r = await service.eraseRequester(
          A,
          {
            case_ids: [viaForm.id, "scase_unknown"],
            emails: ["erase.me@example.test"],
          },
          admin
        )
        expect(r.case_ids.sort()).toEqual([viaForm.id, manual.id].sort())
        // viaForm: inbound + deleted inbound; manual: inbound + draft
        expect(r.redacted).toBe(4)
        const rows = await sql(
          `select "id", "case_id", "direction", "body" from "support_message" where "case_id" in (?, ?, ?, ?)`,
          [viaForm.id, manual.id, otherStore.id, unrelated.id]
        )
        for (const m of rows) {
          const erased =
            [viaForm.id, manual.id].includes(m.case_id) &&
            ["inbound", "outbound_draft"].includes(m.direction)
          if (erased) expect(m.body).toBe(REDACTED_BODY)
          else expect(m.body).not.toBe(REDACTED_BODY)
        }
        // G2 (B124-07): the sent reply keeps its text, loses the recipient
        // and the personal data it quotes; a reply without any is untouched.
        expect(r.anonymised).toBe(1)
        const [sent] = await sql(
          `select "body" from "support_message" where "id" = 'smsg_t_appr'`
        )
        expect(sent.body).toBe(
          "Dear [name removed],\n\nWe will call you on [phone removed] and ship to [address removed], [postcode removed] Amsterdam. Copy to [e-mail removed].\n\nKind regards"
        )
        const [plain] = await sql(
          `select "body" from "support_message" where "id" = 'smsg_t_appr_plain'`
        )
        expect(plain.body).toBe("approved stays")
        const [hashes] = await sql(
          `select count(*)::int as n from "support_case" where "id" = ? and "sender_email_hash" is null`,
          [manual.id]
        )
        expect(hashes.n).toBe(1)
        const [kept] = await sql(
          `select "sender_email_hash" from "support_case" where "id" = ?`,
          [otherStore.id]
        )
        expect(kept.sender_email_hash).not.toBeNull()
        const ev = (await service.getCase(A, manual.id)).events.filter(
          (e) => e.type === "requester_erased"
        )
        expect(ev).toHaveLength(1)
        expect(ev[0].data).toMatchObject({ replies_anonymised: 1 })
        expect(JSON.stringify(ev)).not.toContain("0687654321")
        expect(JSON.stringify(ev)).not.toContain("Erik")
        // Idempotent: nothing left to redact, and the sender hash is gone.
        const again = await service.eraseRequester(
          A,
          { case_ids: [viaForm.id], emails: ["erase.me@example.test"] },
          admin
        )
        expect(again).toEqual({
          case_ids: [viaForm.id],
          redacted: 0,
          anonymised: 0,
        })
        // Double run on the manual case: the scrub is stable, nothing changes.
        const twice = await service.eraseRequester(
          A,
          { case_ids: [manual.id], emails: ["erase.me@example.test"] },
          admin
        )
        expect(twice).toMatchObject({ redacted: 0, anonymised: 0 })
        const [sentAgain] = await sql(
          `select "body" from "support_message" where "id" = 'smsg_t_appr'`
        )
        expect(sentAgain.body).toBe(sent.body)
      })
    })

    describe("retention sweep", () => {
      it("redacts inbound text of old resolved/closed cases only, once, with one event per case", async () => {
        const old = await newCase()
        const open = await newCase()
        const fresh = await newCase()
        for (const c of [old, open, fresh])
          await service.addInboundMessage(A, c.id, "call 0612345678", admin)
        await service.addInternalNote(A, old.id, "note stays", admin)
        await sql(
          `update "support_case" set "status" = 'closed', "updated_at" = '2020-01-01' where "id" = ?`,
          [old.id]
        )
        await sql(
          `update "support_case" set "updated_at" = '2020-01-01' where "id" = ?`,
          [open.id]
        )
        await sql(
          `update "support_case" set "status" = 'resolved' where "id" = ?`,
          [fresh.id]
        )
        const before = new Date("2024-01-01T00:00:00Z")
        const r = await service.redactExpiredInbound(before)
        expect(r.cases).toBe(1)
        expect(r.redacted).toBeGreaterThanOrEqual(1)
        const oldAfter = await service.getCase(A, old.id)
        for (const m of oldAfter.messages)
          expect(m.body).toBe(
            m.direction === "inbound" ? REDACTED_BODY : "note stays"
          )
        const ev = oldAfter.events.filter((e) => e.type === "inbound_redacted")
        expect(ev).toHaveLength(1)
        expect(JSON.stringify(ev)).not.toContain("0612345678")
        // open (not resolved/closed) and recently updated cases are untouched
        for (const c of [open, fresh])
          expect(
            (await service.getCase(A, c.id)).messages.some(
              (m) => m.body === "call 0612345678"
            )
          ).toBe(true)
        // excluded case and dry mode: nothing to do / nothing changed
        const again = await newCase()
        await service.addInboundMessage(A, again.id, "call 0687654321", admin)
        await sql(
          `update "support_case" set "status" = 'closed', "updated_at" = '2020-01-01' where "id" = ?`,
          [again.id]
        )
        expect(
          await service.redactExpiredInbound(before, {
            exclude_case_ids: [again.id],
          })
        ).toEqual({ cases: 0, redacted: 0 })
        expect(
          await service.redactExpiredInbound(before, { dry: true })
        ).toEqual({ cases: 1, redacted: 2 })
        expect(
          (await service.getCase(A, again.id)).messages.some(
            (m) => m.body === "call 0687654321"
          )
        ).toBe(true)
        expect(
          await service.redactExpiredInbound(before, { batch: 1 })
        ).toEqual({ cases: 1, redacted: 2 })
        // idempotent
        expect(await service.redactExpiredInbound(before)).toEqual({
          cases: 0,
          redacted: 0,
        })
      })
    })

    describe("migration", () => {
      const queries = async (dir: "up" | "down") => {
        const m = new Migration20261211165018({} as never, {} as never)
        await m[dir]()
        return m.getQueries() as unknown as string[]
      }
      const tables = async () =>
        (
          await sql(
            `select table_name from information_schema.tables where table_schema = 'public' and (table_name like 'support_%' or table_name = 'knowledge_item') order by 1`
          )
        ).map((r: any) => r.table_name)

      it("creates the tables and the null-safe unique version index, then drops them", async () => {
        for (const q of await queries("down")) await sql(q)
        expect(await tables()).toEqual([])
        for (const q of await queries("up")) await sql(q)
        expect(await tables()).toEqual([
          "knowledge_item",
          "support_case",
          "support_case_event",
          "support_message",
        ])
        const insert = (id: string) =>
          sql(
            `insert into "knowledge_item" ("id", "key", "store_id", "market", "language", "version", "status", "body", "source", "owner", "effective_from")
             values (?, 'k', null, null, 'en', 1, 'draft', 'b', 's', 'o', now())`,
            [id]
          )
        await insert("kitem_x1")
        await expect(insert("kitem_x2")).rejects.toThrow(
          /IDX_knowledge_item_version_unique|duplicate/
        )
      })
    })
  },
})
