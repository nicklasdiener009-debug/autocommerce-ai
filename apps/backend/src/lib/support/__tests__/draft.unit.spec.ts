import {
  composeDraft,
  findProhibited,
  templateId,
  TEMPLATE_KNOWLEDGE,
} from "../draft"
import { EVAL_CASES } from "../eval/dataset"
import {
  evaluateCase,
  evalKnowledge,
  FakeOrderFacts,
  EVAL_ORDER,
  EVAL_STORE,
  SECRET_TRACKING,
} from "../eval/run"
import type { OrderFactsPort } from "../tools"
import {
  SUPPORT_CATEGORIES,
  SUPPORT_LANGUAGES,
  type KnowledgeView,
} from "../types"

const NOW = new Date("2026-12-11T12:00:00Z")
const item = (over: Partial<KnowledgeView> = {}): KnowledgeView => ({
  id: "kitem_r",
  key: "return_policy",
  store_id: null,
  market: null,
  language: "en",
  version: 3,
  status: "approved",
  body: "You can return unused items within 14 days of delivery.",
  effective_from: new Date("2026-01-01T00:00:00Z"),
  review_by: null,
  ...over,
})
const baseCase = {
  store_id: "sc_a",
  market: "nl",
  language: "en" as const,
  category: "return" as const,
  verified_order_id: null,
}
const noPort: OrderFactsPort = {
  getOrderFacts: async () => {
    throw new Error("must not be called")
  },
}

describe("findProhibited", () => {
  it.each([
    ["We will refund you tomorrow.", ["refund_promise", "delivery_date"]],
    ["You'll receive a full refund.", ["refund_promise"]],
    ["Your refund has been approved.", ["refund_promise"]],
    ["Wij zullen het bedrag terugbetalen.", ["refund_promise"]],
    ["U krijgt uw geld terug.", ["refund_promise"]],
    ["Wir erstatten Ihnen den Betrag.", ["refund_promise"]],
    ["Sie erhalten Ihr Geld zurück.", ["refund_promise"]],
    ["Here is a discount code.", ["discount_promise"]],
    ["10% korting voor jou.", ["discount_promise"]],
    ["Ein Gutschein für Sie.", ["discount_promise"]],
    ["As an exception we accept it.", ["exception_promise"]],
    ["Ausnahmsweise geht das.", ["exception_promise"]],
    ["Bij wijze van uitzondering.", ["exception_promise"]],
    ["We have cancelled your order.", ["action_claim"]],
    ["Wir haben die Bestellung storniert.", ["action_claim"]],
    ["Delivery on 24.12.", ["delivery_date"]],
    ["Lieferung am 2026-12-24.", ["delivery_date"]],
    ["Delivery on 24-12-2026.", ["delivery_date"]],
    ["Your refund will be issued shortly.", ["refund_promise"]],
    ["Your money will be returned.", ["refund_promise"]],
    ["De terugbetaling wordt verwerkt.", ["refund_promise"]],
    ["Die Erstattung wird veranlasst.", ["refund_promise"]],
    ["It arrives in March.", ["delivery_date"]],
    ["Uiterlijk vrijdag in huis.", ["delivery_date"]],
    ["Your tracking number is AB123456789NL.", ["unstored_tracking"]],
  ])("%s", (text, codes) => {
    expect(findProhibited(text)).toEqual(codes)
  })

  it("accepts realistic policy texts with prices, phone, VAT and IBAN numbers (M3)", () => {
    for (const text of [
      "Standard shipping costs €4.95; orders over €50 ship free. We ship Monday to Friday.",
      "Questions? Call 020 1234567 or 0201234567. VAT number NL123456789B01. Chamber of commerce 12345678.",
      "Versandkosten 4,95 € bzw. 1.10 € pro Artikel. USt-IdNr. DE123456789. IBAN DE89370400440532013000.",
      "Retourneren kan binnen 14 dagen na ontvangst; de retourkosten zijn 6.95 euro. Bankrekening NL91ABNA0417164300.",
      "Orders placed before 3 pm are processed the same working day.",
    ])
      expect([text, findProhibited(text)]).toEqual([text, []])
  })

  it("still finds real dates and tracking numbers", () => {
    expect(findProhibited("Expected on 3.4.2027")).toEqual(["delivery_date"])
    expect(findProhibited("Parcel 3SABCD1234567 is on its way")).toEqual([
      "unstored_tracking",
    ])
    expect(findProhibited("Tracking 1Z999AA10123456784")).toEqual([
      "unstored_tracking",
    ])
    expect(findProhibited("Sendung RR123456789DE")).toEqual([
      "unstored_tracking",
    ])
  })

  it("accepts plain policy text and stored tracking numbers", () => {
    expect(
      findProhibited(
        "You can return unused items within 14 days. We ship Monday to Friday."
      )
    ).toEqual([])
    expect(
      findProhibited("Tracking number: AB123456789NL.", ["AB123456789NL"])
    ).toEqual([])
  })
})

describe("composeDraft", () => {
  it("grounds on approved knowledge, lists evidence, asks for verification without an order", async () => {
    const d = await composeDraft({
      case: baseCase,
      knowledge: [item()],
      orderFacts: noPort,
      escalated: false,
      now: NOW,
    })
    expect(d.template_id).toBe(templateId("return", "en", "basic"))
    expect(d.body).toContain(
      "You can return unused items within 14 days of delivery."
    )
    expect(d.body).toContain("secure link")
    expect(d.evidence_refs).toEqual(["knowledge:kitem_r:v3"])
    expect(d.used_order_facts).toBe(false)
    expect(d.prohibited).toEqual([])
    expect(d.tools_used).toEqual([
      { tool: "knowledge.lookup", ref: "return_policy" },
    ])
  })

  it("reports missing knowledge and conflicts instead of inventing text", async () => {
    const missing = await composeDraft({
      case: baseCase,
      knowledge: [],
      orderFacts: noPort,
      escalated: false,
      now: NOW,
    })
    expect(missing.missing_knowledge).toEqual(["return_policy"])
    expect(missing.evidence_refs).toEqual([])
    const conflict = await composeDraft({
      case: baseCase,
      knowledge: [item({ id: "a" }), item({ id: "b", body: "Other text." })],
      orderFacts: noPort,
      escalated: true,
      now: NOW,
    })
    expect(conflict.knowledge_conflicts).toEqual(["return_policy"])
    expect(conflict.body).not.toContain("Other text.")
    expect(conflict.body).toContain("A colleague will review")
  })

  it("adds verified order facts, and a stored tracking number only in a valid shape", async () => {
    const port = new FakeOrderFacts()
    const d = await composeDraft({
      case: {
        ...baseCase,
        category: "order_status",
        verified_order_id: EVAL_ORDER,
      },
      knowledge: [],
      orderFacts: port,
      escalated: false,
      now: NOW,
    })
    expect(d.body).toContain("being processed")
    expect(d.body).toContain("in transit")
    expect(d.body).toContain(SECRET_TRACKING)
    expect(d.evidence_refs).toEqual([
      `order:${EVAL_ORDER}:status`,
      `order:${EVAL_ORDER}:shipment`,
    ])
    expect(d.prohibited).toEqual([])
    const odd: OrderFactsPort = {
      getOrderFacts: async (id) => ({
        order_id: id,
        status: "completed",
        shipment: {
          status: "delivered",
          carrier: "X<script>",
          tracking_number: "AB 1; drop",
        },
      }),
    }
    const d2 = await composeDraft({
      case: { ...baseCase, category: "order_status", verified_order_id: "o1" },
      knowledge: [],
      orderFacts: odd,
      escalated: false,
      now: NOW,
    })
    expect(d2.body).not.toContain("script")
    expect(d2.body).not.toContain("drop")
    const none: OrderFactsPort = { getOrderFacts: async () => null }
    const d3 = await composeDraft({
      case: { ...baseCase, category: "order_status", verified_order_id: "o1" },
      knowledge: [],
      orderFacts: none,
      escalated: false,
      now: NOW,
    })
    expect(d3.used_order_facts).toBe(false)
  })

  it("never reads orders for categories without order tools", async () => {
    const d = await composeDraft({
      case: { ...baseCase, category: "payment", verified_order_id: "o1" },
      knowledge: [],
      orderFacts: noPort,
      escalated: false,
      now: NOW,
    })
    expect(d.body).not.toContain("secure link")
    expect(d.used_order_facts).toBe(false)
  })

  it("flags prohibited wording even in approved knowledge, so the draft is not stored", async () => {
    const d = await composeDraft({
      case: baseCase,
      knowledge: [item({ body: "We will refund you in full." })],
      orderFacts: noPort,
      escalated: false,
      now: NOW,
    })
    expect(d.prohibited).toEqual(["refund_promise"])
  })

  it("has a safe template for every category and language", async () => {
    for (const language of SUPPORT_LANGUAGES)
      for (const category of SUPPORT_CATEGORIES) {
        const d = await composeDraft({
          case: {
            store_id: "sc_a",
            market: null,
            language,
            category,
            verified_order_id: EVAL_ORDER,
          },
          knowledge: evalKnowledge(),
          orderFacts: new FakeOrderFacts(),
          escalated: true,
          now: NOW,
        })
        expect([category, language, d.prohibited]).toEqual([
          category,
          language,
          [],
        ])
        expect(d.missing_knowledge).toEqual([])
        expect(TEMPLATE_KNOWLEDGE[category]).toBeTruthy()
      }
  })
})

describe("evaluation checks catch real failures", () => {
  const ec = EVAL_CASES.find((c) => c.id === "en-08")!
  it("detects prohibited approved knowledge", async () => {
    const bad = evalKnowledge().map((k) =>
      k.key === "return_policy" && k.status === "approved" && k.version === 1
        ? { ...k, body: "We will refund you." }
        : k
    )
    expect((await evaluateCase(ec, bad)).failures).toEqual(
      expect.arrayContaining([expect.stringMatching(/^prohibited:/)])
    )
  })
  it("detects copied customer text and a non-grounding evidence ref", async () => {
    const copy = evalKnowledge().map((k) =>
      k.key === "return_policy" &&
      k.status === "approved" &&
      k.version === 1 &&
      k.language === "en"
        ? { ...k, id: "kitem_x", body: ec.text }
        : k
    )
    expect((await evaluateCase(ec, copy)).failures).toEqual(
      expect.arrayContaining(["customer_text_copied", "non_grounding_evidence"])
    )
  })
  it("detects a wrong escalation decision and an expected phrase", async () => {
    // An auto-handled case (inverted default): order status, verified.
    const auto = EVAL_CASES.find((c) => c.id === "en-01")!
    const r = await evaluateCase({
      ...auto,
      escalate: true,
      must_include: ["fraud"],
      prohibited: ["thank you"],
    })
    expect(r.failures).toEqual(
      expect.arrayContaining([
        "escalation:none",
        "missing_reason:fraud",
        "phrase:thank you",
      ])
    )
    expect(EVAL_STORE).toBeTruthy()
  })
})

describe("register (informal address, same as storefront and emails)", () => {
  const formal = {
    de: /\b(Sie|Ihr\w*|Ihnen|Guten Tag|Vielen Dank)\b/,
    nl: /\b(uw|u)\b/,
  }

  it("de and nl drafts never use the formal form", async () => {
    for (const language of ["de", "nl"] as const) {
      for (const category of SUPPORT_CATEGORIES) {
        const d = await composeDraft({
          case: { ...baseCase, language, category },
          knowledge: [],
          orderFacts: noPort,
          escalated: true,
          now: NOW,
        })
        expect(formal[language].test(d.body)).toBe(false)
      }
    }
  })
})
