import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { Migration20261211165018 } from "../migrations/Migration20261211165018"
import KnowledgeItem from "../models/knowledge-item"
import SupportCase from "../models/support-case"
import SupportCaseEvent from "../models/support-case-event"
import SupportMessage from "../models/support-message"
import type SupportModuleService from "../service"
import type { SupportActor } from "../service"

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
  evidence_refs: ["knowledge:kitem_1:v1"],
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
    const sql = (q: string, params: unknown[] = []) => MikroOrmWrapper.forkManager().execute(q, params) as Promise<any[]>
    const newCase = (store = A) =>
      service.createCase(store, { market: "nl", language: "en", channel: "email", body: "Where is my order?" }, admin)

    describe("cases", () => {
      it("creates a case with its inbound message and history", async () => {
        const c = await newCase()
        expect(c).toMatchObject({ store_id: A, status: "new", identity_state: "none", order_id: null, priority: "normal", category: null })
        const full = await service.getCase(A, c.id)
        expect(full.messages.map((m) => [m.direction, m.body])).toEqual([["inbound", "Where is my order?"]])
        expect(full.events.map((e) => e.type)).toEqual(["created", "message_added"])
        // The history holds ids and codes, never the message text.
        expect(JSON.stringify(full.events)).not.toContain("Where is my order")
      })

      it("isolates stores: a case of store A is invisible and immutable from store B", async () => {
        const c = await newCase(A)
        await newCase(B)
        await expect(service.getCase(B, c.id)).rejects.toMatchObject({ code: "case_not_found", status: 404 })
        await expect(service.addInternalNote(B, c.id, "x", admin)).rejects.toMatchObject({ status: 404 })
        await expect(service.recordClassification(B, c.id, cls, [], system)).rejects.toMatchObject({ status: 404 })
        await expect(service.recordIdentity(B, c.id, { verified: true, order_id: "order_1" }, admin)).rejects.toMatchObject({ status: 404 })
        await expect(service.escalateCase(B, c.id, ["manual_review"], admin)).rejects.toMatchObject({ status: 404 })
        await expect(service.addDraft(B, c.id, draft(), [], admin)).rejects.toMatchObject({ status: 404 })
        const { message } = await service.addDraft(A, c.id, draft(), [], admin)
        await expect(service.approveDraft(B, c.id, message.id, "user_1")).rejects.toMatchObject({ status: 404 })
        await expect(service.rejectDraft(B, c.id, message.id, "inaccurate", "user_1")).rejects.toMatchObject({ status: 404 })
        expect((await service.listCases(A)).cases.map((x) => x.store_id)).toEqual([A])
        expect((await service.listCases(B)).count).toBe(1)
        expect((await service.getCase(A, c.id)).status).toBe("new")
      })

      it("filters and pages the list", async () => {
        const c1 = await newCase()
        await newCase()
        await service.recordClassification(A, c1.id, cls, [], system)
        expect((await service.listCases(A, { status: "open" })).cases.map((c) => c.id)).toEqual([c1.id])
        expect((await service.listCases(A, { category: "order_status", priority: "normal" })).count).toBe(1)
        expect((await service.listCases(A, {}, { limit: 1 })).cases).toHaveLength(1)
        await expect(service.listCases(A, { status: "bogus" as never })).rejects.toMatchObject({ status: 400 })
      })

      it("validates input", async () => {
        await expect(service.createCase(A, { language: "fr" as never, channel: "email", body: "x" }, admin)).rejects.toMatchObject({ status: 400 })
        await expect(service.createCase(A, { language: "en", channel: "email", body: " " }, admin)).rejects.toMatchObject({ status: 400 })
        await expect(service.createCase(A, { language: "en", channel: "email", body: "x".repeat(10_001) }, admin)).rejects.toMatchObject({ status: 400 })
        await expect(service.createCase(A, { language: "en", channel: "email", body: "x", market: "NLD" }, admin)).rejects.toMatchObject({ status: 400 })
        await expect(service.createCase("bad store!", { language: "en", channel: "email", body: "x" }, admin)).rejects.toMatchObject({ status: 400 })
        await expect(service.createCase(A, { language: "en", channel: "email", body: "x" }, { type: "robot" } as never)).rejects.toMatchObject({ status: 400 })
      })

      it("adds notes and inbound messages; an inbound message reopens a waiting case; a closed case refuses", async () => {
        const c = await newCase()
        const note = await service.addInternalNote(A, c.id, "Checked with warehouse.", admin)
        expect(note.direction).toBe("internal_note")
        await sql(`update "support_case" set "status" = 'waiting_customer' where "id" = ?`, [c.id])
        await service.addInboundMessage(A, c.id, "Any news?", system)
        expect((await service.getCase(A, c.id)).status).toBe("open")
        await sql(`update "support_case" set "status" = 'closed' where "id" = ?`, [c.id])
        await expect(service.addInternalNote(A, c.id, "late", admin)).rejects.toMatchObject({ code: "case_closed", status: 409 })
        await expect(service.recordClassification(A, c.id, cls, [], system)).rejects.toMatchObject({ status: 409 })
        await expect(service.escalateCase(A, c.id, ["manual_review"], admin)).rejects.toMatchObject({ status: 409 })
        await expect(service.recordIdentity(A, c.id, { verified: false }, admin)).rejects.toMatchObject({ status: 409 })
        await expect(service.addDraft(A, c.id, draft(), [], admin)).rejects.toMatchObject({ status: 409 })
        const { text } = await service.inboundText(A, c.id)
        expect(text).toBe("Where is my order?\nAny news?")
      })

      it("refuses the generated writers", async () => {
        await expect((service as any).createSupportCases({ store_id: A })).rejects.toMatchObject({ code: "write_forbidden" })
        await expect((service as any).updateSupportMessages({ id: "x" })).rejects.toMatchObject({ code: "write_forbidden" })
        await expect((service as any).deleteSupportCaseEvents("x")).rejects.toMatchObject({ code: "write_forbidden" })
        await expect((service as any).createKnowledgeItems({})).rejects.toMatchObject({ code: "write_forbidden" })
      })
    })

    describe("classification and escalation", () => {
      it("stores the classification, opens the case and escalates with reasons", async () => {
        const c = await newCase()
        const after = await service.recordClassification(A, c.id, { ...cls, category: "complaint", urgency: "high", signals: ["complaint"] as never }, ["complaint"], system)
        expect(after).toMatchObject({ category: "complaint", priority: "high", status: "escalated", escalation_reasons: ["complaint"], signals: ["complaint"], confidence: "high" })
        const again = await service.escalateCase(A, c.id, ["complaint", "manual_review"], admin)
        expect(again.escalation_reasons).toEqual(["complaint", "manual_review"])
        // Nothing new: no extra event.
        await service.escalateCase(A, c.id, ["manual_review"], admin)
        const types = (await service.getCase(A, c.id)).events.map((e) => e.type)
        expect(types.filter((t) => t === "escalated")).toHaveLength(2)
        await expect(service.escalateCase(A, c.id, [], admin)).rejects.toMatchObject({ status: 400 })
        await expect(service.escalateCase(A, c.id, ["because" as never], admin)).rejects.toMatchObject({ status: 400 })
        await expect(service.recordClassification(A, c.id, { ...cls, signals: ["evil"] as never }, [], system)).rejects.toMatchObject({ status: 400 })
      })
    })

    describe("identity (5.2)", () => {
      it("sets order_id only from a verified result; the third failure escalates", async () => {
        const c = await newCase()
        let r = await service.recordIdentity(A, c.id, { verified: false }, admin)
        expect(r).toMatchObject({ identity_state: "failed", identity_failures: 1, order_id: null, status: "new" })
        r = await service.recordIdentity(A, c.id, { verified: false }, admin)
        expect(r.status).toBe("new")
        r = await service.recordIdentity(A, c.id, { verified: false }, admin)
        expect(r).toMatchObject({ identity_failures: 3, status: "escalated", escalation_reasons: ["identity_uncertain"] })
        const v = await newCase()
        const ok = await service.recordIdentity(A, v.id, { verified: true, order_id: "order_123" }, admin)
        expect(ok).toMatchObject({ identity_state: "verified_order_token", order_id: "order_123" })
        // A later failure counts but does not undo the verification.
        const later = await service.recordIdentity(A, v.id, { verified: false }, admin)
        expect(later).toMatchObject({ identity_state: "verified_order_token", identity_failures: 1 })
        await expect(service.recordIdentity(A, v.id, { verified: true, order_id: "bad id!" }, admin)).rejects.toMatchObject({ status: 400 })
      })
    })

    describe("drafts", () => {
      it("stores a draft, approves it once, refuses a second decision", async () => {
        const c = await newCase()
        const { message } = await service.addDraft(A, c.id, draft(), [], admin)
        expect(message).toMatchObject({ direction: "outbound_draft", template_id: "tpl_order_status_en_v1", evidence_refs: ["knowledge:kitem_1:v1"] })
        const approved = await service.approveDraft(A, c.id, message.id, "user_9")
        expect(approved).toMatchObject({ direction: "outbound_approved", approved_by: "user_9" })
        await expect(service.approveDraft(A, c.id, message.id, "user_9")).rejects.toMatchObject({ code: "draft_already_decided", status: 409 })
        await expect(service.rejectDraft(A, c.id, message.id, "inaccurate", "user_9")).rejects.toMatchObject({ status: 409 })
        const ctx = await service.draftContext(A, c.id)
        expect(ctx).toMatchObject({ rejected_drafts: 0, template_ids: ["tpl_order_status_en_v1"] })
      })

      it("refuses approving a note, an inbound message or an unknown id", async () => {
        const c = await newCase()
        const note = await service.addInternalNote(A, c.id, "n", admin)
        await expect(service.approveDraft(A, c.id, note.id, "user_1")).rejects.toMatchObject({ code: "message_not_found", status: 404 })
        await expect(service.approveDraft(A, c.id, "smsg_missing", "user_1")).rejects.toMatchObject({ status: 404 })
        const other = await newCase()
        const { message } = await service.addDraft(A, other.id, draft(), [], admin)
        await expect(service.approveDraft(A, c.id, message.id, "user_1")).rejects.toMatchObject({ status: 404 })
      })

      it("the second rejected draft escalates with repeated_failure; a rejected draft cannot be approved", async () => {
        const c = await newCase()
        const d1 = (await service.addDraft(A, c.id, draft("t1"), [], admin)).message
        const r1 = await service.rejectDraft(A, c.id, d1.id, "inaccurate", "user_1")
        expect(r1.case.status).toBe("new")
        expect(r1.message.reject_reason).toBe("inaccurate")
        await expect(service.approveDraft(A, c.id, d1.id, "user_1")).rejects.toMatchObject({ code: "draft_already_decided" })
        const d2 = (await service.addDraft(A, c.id, draft("t2"), [], admin)).message
        const r2 = await service.rejectDraft(A, c.id, d2.id, "wrong_tone", "user_1")
        expect(r2.case).toMatchObject({ status: "escalated", escalation_reasons: ["repeated_failure"] })
        await expect(service.rejectDraft(A, c.id, d2.id, "bogus" as never, "user_1")).rejects.toMatchObject({ status: 400 })
        expect((await service.draftContext(A, c.id)).rejected_drafts).toBe(2)
      })

      it("escalates with the reasons passed alongside a draft", async () => {
        const c = await newCase()
        const { case: after } = await service.addDraft(A, c.id, draft(), ["conflicting_knowledge"], system)
        expect(after).toMatchObject({ status: "escalated", escalation_reasons: ["conflicting_knowledge"] })
        await expect(service.addDraft(A, c.id, { ...draft(), evidence_refs: "x" as never }, [], system)).rejects.toMatchObject({ status: 400 })
      })

      it("lets exactly one of two concurrent approvals win", async () => {
        const c = await newCase()
        const { message } = await service.addDraft(A, c.id, draft(), [], admin)
        const results = await Promise.allSettled([
          service.approveDraft(A, c.id, message.id, "user_1"),
          service.approveDraft(A, c.id, message.id, "user_2"),
          service.rejectDraft(A, c.id, message.id, "other", "user_3"),
        ])
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
      })
    })

    describe("knowledge (5.3)", () => {
      it("versions per scope, approves and retires, admin decisions recorded", async () => {
        const v1 = await service.createKnowledgeDraft(knowledge())
        const v2 = await service.createKnowledgeDraft(knowledge({ body: "Updated." }))
        const global = await service.createKnowledgeDraft(knowledge({ store_id: null }))
        const market = await service.createKnowledgeDraft(knowledge({ market: "nl" }))
        expect([v1.version, v2.version, global.version, market.version]).toEqual([1, 2, 1, 1])
        expect(v1.status).toBe("draft")
        const ap = await service.approveKnowledge(A, v1.id, "user_1")
        expect(ap).toMatchObject({ status: "approved", approved_by: "user_1" })
        await expect(service.approveKnowledge(A, v1.id, "user_1")).rejects.toMatchObject({ code: "knowledge_state_conflict", status: 409 })
        const rt = await service.retireKnowledge(A, v1.id, "user_2")
        expect(rt).toMatchObject({ status: "retired", retired_by: "user_2" })
        await expect(service.retireKnowledge(A, v1.id, "user_2")).rejects.toMatchObject({ status: 409 })
        await expect(service.approveKnowledge(A, v1.id, "user_2")).rejects.toMatchObject({ status: 409 })
        await service.approveKnowledge(A, global.id, "user_1")
        expect((await service.approvedKnowledge(A, "en")).map((k) => k.id)).toEqual([global.id])
        expect((await service.approvedKnowledge(A, "de"))).toEqual([])
      })

      it("isolates stores: items of store A are invisible and immutable from store B; all-store items are shared", async () => {
        const a = await service.createKnowledgeDraft(knowledge())
        const g = await service.createKnowledgeDraft(knowledge({ store_id: null, key: "shipping_policy" }))
        await expect(service.approveKnowledge(B, a.id, "user_1")).rejects.toMatchObject({ code: "knowledge_not_found", status: 404 })
        await expect(service.retireKnowledge(B, a.id, "user_1")).rejects.toMatchObject({ status: 404 })
        expect((await service.listKnowledge(B)).items.map((k) => k.id)).toEqual([g.id])
        expect((await service.listKnowledge(A)).count).toBe(2)
        expect((await service.listKnowledge(A, { key: "return_policy", status: "draft", language: "en" })).items.map((k) => k.id)).toEqual([a.id])
        await service.approveKnowledge(B, g.id, "user_1")
        expect((await service.approvedKnowledge(A, "en")).map((k) => k.id)).toEqual([g.id])
        await expect(service.listKnowledge(A, { key: "Bad Key" })).rejects.toMatchObject({ status: 400 })
      })

      it("validates items", async () => {
        await expect(service.createKnowledgeDraft(knowledge({ key: "Bad" }))).rejects.toMatchObject({ status: 400 })
        await expect(service.createKnowledgeDraft(knowledge({ effective_from: "nope" }))).rejects.toMatchObject({ status: 400 })
        await expect(service.createKnowledgeDraft(knowledge({ review_by: new Date("2025-01-01") }))).rejects.toMatchObject({ status: 400 })
        await expect(service.createKnowledgeDraft(knowledge({ language: "fr" }))).rejects.toMatchObject({ status: 400 })
        const ok = await service.createKnowledgeDraft(knowledge({ review_by: "2027-01-01T00:00:00Z", effective_from: "2026-02-01T00:00:00Z" }))
        expect(ok.review_by?.toISOString()).toBe("2027-01-01T00:00:00.000Z")
      })

      it("gives concurrent drafts of one scope distinct versions", async () => {
        const made = await Promise.all(Array.from({ length: 8 }, () => service.createKnowledgeDraft(knowledge({ store_id: null }))))
        expect(made.map((m) => m.version).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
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
        expect(await tables()).toEqual(["knowledge_item", "support_case", "support_case_event", "support_message"])
        const insert = (id: string) =>
          sql(
            `insert into "knowledge_item" ("id", "key", "store_id", "market", "language", "version", "status", "body", "source", "owner", "effective_from")
             values (?, 'k', null, null, 'en', 1, 'draft', 'b', 's', 'o', now())`,
            [id]
          )
        await insert("kitem_x1")
        await expect(insert("kitem_x2")).rejects.toThrow(/IDX_knowledge_item_version_unique|duplicate/)
      })
    })
  },
})
