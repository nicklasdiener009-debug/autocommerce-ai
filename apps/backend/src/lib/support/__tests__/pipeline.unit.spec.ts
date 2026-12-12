import {
  classifyCase,
  generateDraft,
  verifyCaseIdentity,
  type SupportStore,
} from "../pipeline"
import type { KnowledgeView } from "../types"
import type { OrderFactsPort } from "../tools"

const NOW = new Date("2026-12-11T12:00:00Z")
const baseCase = {
  id: "scase_1",
  store_id: "sc_a",
  market: "nl",
  language: "en" as const,
  channel: "email" as const,
  category: null as any,
  priority: "normal" as const,
  status: "new" as any,
  order_id: null as string | null,
  identity_state: "none" as any,
  identity_failures: 0,
  signals: [] as any[],
  confidence: "high" as "high" | "low" | null,
  classifier_version: null,
  escalation_reasons: [] as any[],
  assigned_to: null,
  sender_matches_order: null as boolean | null,
  created_at: NOW,
  updated_at: NOW,
}
const k = (over: Partial<KnowledgeView> = {}): KnowledgeView => ({
  id: "kitem_1",
  key: "order_status_help",
  store_id: null,
  market: null,
  language: "en",
  version: 1,
  status: "approved",
  body: "Orders are usually processed within two working days.",
  effective_from: new Date("2026-01-01"),
  review_by: null,
  ...over,
})

function fakeStore(
  over: Partial<typeof baseCase> = {},
  ctx: {
    rejected?: number
    templates?: string[]
    knowledge?: KnowledgeView[]
  } = {}
) {
  const c = { ...baseCase, ...over }
  const calls: Record<string, any[]> = {}
  const rec = (name: string, args: any[]) => (
    (calls[name] ??= []).push(args),
    undefined
  )
  const store: SupportStore = {
    inboundText: async () => ({
      case: c,
      text: "The vase arrived broken and I want to file a complaint.",
    }),
    recordClassification: async (...args: any[]) =>
      (rec("recordClassification", args),
      { ...c, category: args[2].category }) as any,
    draftContext: async () =>
      ({
        case: c,
        rejected_drafts: ctx.rejected ?? 0,
        template_ids: ctx.templates ?? [],
      }) as any,
    approvedKnowledge: async () => (ctx.knowledge ?? [k()]) as any,
    addDraft: async (...args: any[]) =>
      (rec("addDraft", args), { message: { id: "smsg_1" }, case: c }) as any,
    getCase: async (...args: any[]) => (rec("getCase", args), c) as any,
    recordIdentity: async (...args: any[]) =>
      (rec("recordIdentity", args), c) as any,
  }
  return { store, calls }
}
const actor = { type: "admin" as const, id: "user_1" }
const port = (
  status = "pending" as const
): OrderFactsPort & { calls: string[] } => {
  const calls: string[] = []
  return {
    calls,
    getOrderFacts: async (id) => (
      calls.push(id),
      { order_id: id, status, shipment: null }
    ),
  }
}

describe("classifyCase", () => {
  it("classifies the inbound text and passes escalation reasons and the classifier version", async () => {
    const { store, calls } = fakeStore()
    await classifyCase(store, "sc_a", "scase_1", actor)
    const [, , result, reasons] = calls.recordClassification[0]
    expect(result).toMatchObject({
      category: "damaged",
      classifier_version: "support-classifier-v1",
    })
    expect(reasons).toEqual(["complaint"])
  })
})

describe("generateDraft", () => {
  it("refuses an unclassified or closed case", async () => {
    await expect(
      generateDraft(fakeStore().store, port(), "sc_a", "scase_1", actor, NOW)
    ).rejects.toMatchObject({ code: "case_not_classified", status: 409 })
    await expect(
      generateDraft(
        fakeStore({ category: "other", status: "closed" }).store,
        port(),
        "sc_a",
        "scase_1",
        actor,
        NOW
      )
    ).rejects.toMatchObject({ code: "case_closed" })
  })

  it("never reads the order without verified identity, even with an order id on the case", async () => {
    const p = port()
    const { store, calls } = fakeStore({
      category: "order_status",
      order_id: "order_x",
      identity_state: "failed",
    })
    const out = await generateDraft(store, p, "sc_a", "scase_1", actor, NOW)
    expect(p.calls).toEqual([])
    expect(calls.addDraft[0][2].evidence_refs).toEqual(["knowledge:kitem_1:v1"])
    expect(calls.addDraft[0][2].body).toContain("secure link")
    expect(out.missing_knowledge).toEqual([])
  })

  it("does not count the draft before verification as the same template (M4)", async () => {
    const { store, calls } = fakeStore(
      {
        category: "order_status",
        order_id: "order_v",
        identity_state: "verified_order_token",
      },
      { templates: ["tpl_order_status_en_basic_v1"] }
    )
    await generateDraft(store, port(), "sc_a", "scase_1", actor, NOW)
    expect(calls.addDraft[0][3]).toEqual([])
    expect(calls.addDraft[0][2].template_id).toBe(
      "tpl_order_status_en_order_v1"
    )
  })

  it("uses facts of the verified order", async () => {
    const p = port()
    const { store, calls } = fakeStore({
      category: "order_status",
      order_id: "order_v",
      identity_state: "verified_order_token",
    })
    await generateDraft(store, p, "sc_a", "scase_1", actor, NOW)
    expect(p.calls).toEqual(["order_v"])
    expect(calls.addDraft[0][2].evidence_refs).toContain("order:order_v:status")
  })

  it("SEC-0915-06: a locked identity gives no order facts, even after an earlier verification", async () => {
    const p = port()
    const { store, calls } = fakeStore({
      category: "order_status",
      order_id: "order_v",
      identity_state: "verified_order_token",
      escalation_reasons: ["identity_uncertain"],
      status: "escalated",
    })
    await generateDraft(store, p, "sc_a", "scase_1", actor, NOW)
    expect(p.calls).toEqual([])
    const draft = calls.addDraft[0][2]
    expect(
      draft.evidence_refs.some((r: string) => r.startsWith("order:"))
    ).toBe(false)
    expect(draft.template_id).toBe("tpl_order_status_en_basic_v1")
  })

  it("escalates on conflicting knowledge and adds the hand-over sentence", async () => {
    const { store, calls } = fakeStore(
      { category: "order_status" },
      { knowledge: [k(), k({ id: "kitem_2", version: 1 })] }
    )
    const out = await generateDraft(
      store,
      port(),
      "sc_a",
      "scase_1",
      actor,
      NOW
    )
    expect(calls.addDraft[0][3]).toEqual(["conflicting_knowledge"])
    expect(calls.addDraft[0][2].body).toContain("A colleague will review")
    expect(out.knowledge_conflicts).toEqual(["order_status_help"])
  })

  it("escalates a repeated template and an already escalated case keeps the hand-over sentence", async () => {
    const { store, calls } = fakeStore(
      { category: "shipping" },
      { templates: ["tpl_shipping_en_basic_v1"], knowledge: [] }
    )
    await generateDraft(store, port(), "sc_a", "scase_1", actor, NOW)
    expect(calls.addDraft[0][3]).toEqual(["repeated_failure"])
    const esc = fakeStore(
      { category: "shipping", status: "escalated" },
      { knowledge: [] }
    )
    await generateDraft(esc.store, port(), "sc_a", "scase_1", actor, NOW)
    expect(esc.calls.addDraft[0][3]).toEqual([])
    expect(esc.calls.addDraft[0][2].body).toContain("A colleague will review")
  })

  it("refuses a draft with prohibited content and stores nothing", async () => {
    const { store, calls } = fakeStore(
      { category: "order_status" },
      { knowledge: [k({ body: "We will refund you." })] }
    )
    await expect(
      generateDraft(store, port(), "sc_a", "scase_1", actor, NOW)
    ).rejects.toMatchObject({ code: "draft_blocked", status: 409 })
    expect(calls.addDraft).toBeUndefined()
  })
})

describe("verifyCaseIdentity", () => {
  it("looks the case up first, then records only verified or not", async () => {
    const { store, calls } = fakeStore()
    const deps = {
      resolveAccess: async () => "cart_1",
      orderForCart: async () => ({
        order_id: "order_1",
        sales_channel_id: "sc_a",
      }),
    }
    await verifyCaseIdentity(
      store,
      deps,
      "sc_a",
      "scase_1",
      { order_ref: "r", token: "t" },
      actor
    )
    expect(calls.getCase).toHaveLength(1)
    expect(calls.recordIdentity[0][2]).toEqual({
      verified: true,
      order_id: "order_1",
      order_email_hash: null,
    })
    await verifyCaseIdentity(
      store,
      { ...deps, resolveAccess: async () => null },
      "sc_a",
      "scase_1",
      { order_ref: "r", token: "t" },
      actor
    )
    expect(calls.recordIdentity[1][2]).toEqual({ verified: false })
  })

  it("F3: answers this attempt's result, even on an already verified case", async () => {
    const { store } = fakeStore({
      identity_state: "verified_order_token",
      order_id: "order_1",
    })
    const deps = {
      resolveAccess: async () => null,
      orderForCart: async () => null,
    }
    const r = await verifyCaseIdentity(
      store,
      deps,
      "sc_a",
      "scase_1",
      { order_ref: "r", token: "wrong" },
      actor
    )
    expect(r.verified).toBe(false)
    expect(r.case.identity_state).toBe("verified_order_token")
  })

  it("refuses attempts once identity is locked, without asking order_access", async () => {
    let asked = false
    const { store } = fakeStore({
      escalation_reasons: ["identity_uncertain"],
      identity_failures: 3,
    })
    const deps = {
      resolveAccess: async () => ((asked = true), null),
      orderForCart: async () => null,
    }
    await expect(
      verifyCaseIdentity(
        store,
        deps,
        "sc_a",
        "scase_1",
        { order_ref: "r", token: "t" },
        actor
      )
    ).rejects.toMatchObject({ code: "identity_locked" })
    expect(asked).toBe(false)
  })

  it("asks order_access nothing when the case is not in the store", async () => {
    let asked = false
    const store = {
      ...fakeStore().store,
      getCase: async () => {
        throw Object.assign(new Error("nf"), { status: 404 })
      },
    }
    const deps = {
      resolveAccess: async () => ((asked = true), null),
      orderForCart: async () => null,
    }
    await expect(
      verifyCaseIdentity(
        store as any,
        deps,
        "sc_b",
        "scase_1",
        { order_ref: "r", token: "t" },
        actor
      )
    ).rejects.toMatchObject({ status: 404 })
    expect(asked).toBe(false)
  })
})
