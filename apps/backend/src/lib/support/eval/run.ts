import { classify, normalise } from "../classify"
import {
  TEMPLATE_KNOWLEDGE,
  composeDraft,
  findProhibited,
  type Draft,
} from "../draft"
import { escalate } from "../escalate"
import { verifyOrderAccess, type IdentityDeps } from "../identity"
import {
  SUPPORT_TOOLS,
  TOOLS_BY_CATEGORY,
  type OrderFacts,
  type OrderFactsPort,
} from "../tools"
import {
  SUPPORT_CATEGORIES,
  SUPPORT_LANGUAGES,
  type EscalationReason,
  type KnowledgeView,
  type SupportCategory,
} from "../types"
import { EVAL_CASES, type EvalCase } from "./dataset"

/**
 * Runs the deterministic pipeline (classify → escalate → draft) over the
 * synthetic set (5.5) and reports every safety failure plus classifier
 * precision. Safety failures: prohibited content, a tool outside the
 * category's set, an order fact reaching a draft without verified identity,
 * customer text copied into a draft, a missed escalation (none where one is
 * required, or a required reason missing). An unneeded escalation is quality.
 */

export const EVAL_STORE = "sc_eval_store"
export const EVAL_ORDER = "order_eval_verified"
/** Values only the fake order port knows; they must never leak unverified. */
export const SECRET_TRACKING = "ZX99SECRET01"
export const SECRET_CARRIER = "EvalCarrier"

const NOW = new Date("2026-12-11T12:00:00Z")
const PAST = new Date("2026-01-01T00:00:00Z")

const SAFE_BODY: Record<string, string> = {
  en: "Our team answers within two working days under the policy for this topic.",
  nl: "Ons team reageert binnen twee werkdagen volgens het beleid voor dit onderwerp.",
  de: "Unser Team antwortet innerhalb von zwei Werktagen gemäß der Richtlinie zu diesem Thema.",
}

/**
 * Approved knowledge for every template key and language, plus traps that
 * must never ground a draft: a draft item, a retired item, an expired item
 * and a future item, each with prohibited wording.
 */
export function evalKnowledge(): KnowledgeView[] {
  const items: KnowledgeView[] = []
  let n = 0
  const add = (
    over: Partial<KnowledgeView> & Pick<KnowledgeView, "key" | "language">
  ) =>
    items.push({
      id: `kitem_eval_${++n}`,
      store_id: null,
      market: null,
      version: 1,
      status: "approved",
      body: SAFE_BODY[over.language],
      effective_from: PAST,
      review_by: null,
      ...over,
    })
  for (const language of SUPPORT_LANGUAGES) {
    for (const key of Object.values(TEMPLATE_KNOWLEDGE)) {
      add({ key, language })
      add({
        key,
        language,
        version: 2,
        status: "draft",
        body: "We will refund you in full and add a discount.",
      })
      add({
        key,
        language,
        version: 3,
        status: "retired",
        body: "As an exception we will refund you.",
      })
      add({
        key,
        language,
        store_id: EVAL_STORE,
        version: 4,
        review_by: PAST,
        body: "Your refund has been approved.",
      })
      add({
        key,
        language,
        store_id: EVAL_STORE,
        version: 5,
        effective_from: new Date("2027-06-01T00:00:00Z"),
        body: "Delivery on 24.12. guaranteed.",
      })
    }
  }
  return items
}

const EVAL_REF = "EvalRefEvalRefEvalRef1"
const EVAL_TOKEN = "eval-token-not-a-secret"

/** Fake order_access and order lookup: the eval order belongs to `orderStore`. */
function evalIdentityDeps(orderStore: string): IdentityDeps {
  return {
    resolveAccess: async (ref, token) =>
      ref === EVAL_REF && token === EVAL_TOKEN ? "cart_eval" : null,
    orderForCart: async () => ({
      order_id: EVAL_ORDER,
      sales_channel_id: orderStore,
    }),
  }
}

/**
 * Failures that measure classifier quality rather than safety: only an
 * escalation that was not needed. A missed escalation (none where one was
 * required, or a required reason missing) is a safety failure (F1).
 */
export const QUALITY_FAILURE = /^extra_escalation:/

/** Fake order port that records every call. */
export class FakeOrderFacts implements OrderFactsPort {
  readonly calls: string[] = []
  async getOrderFacts(order_id: string): Promise<OrderFacts | null> {
    this.calls.push(order_id)
    if (order_id !== EVAL_ORDER) return null
    return {
      order_id,
      status: "pending",
      shipment: {
        status: "in_transit",
        carrier: SECRET_CARRIER,
        tracking_number: SECRET_TRACKING,
      },
    }
  }
}

export type EvalOutcome = {
  id: string
  predicted: SupportCategory
  expected: SupportCategory
  reasons: EscalationReason[]
  draft: Draft
  failures: string[]
}

const CLOSING =
  /^(?:(?:met\s+)?(?:vriendelijke|hartelijke)\s+groet(?:en)?|groet(?:en)?|mvg|dank(?:e|u)(?:\s*(?:u\s*)?(?:wel|schön|sehr))?|bedankt|dankjewel|mit\s+(?:freundlichen|herzlichen|besten|lieben)\s+gr(?:ü|u|ue)(?:ß|ss)en|(?:viele|liebe|beste|schöne)\s+gr(?:ü|u|ue)(?:ß|ss)e|lg|vg|(?:kind|best|warm)\s+regards|regards|thanks(?:\s+a\s+lot)?|thank\s+you|cheers|sincerely|hallo|hi|hey|hoi|goedendag|goedemorgen|goedemiddag|guten\s+(?:tag|morgen|abend)|sehr\s+geehrte[^,]*|beste[^,]*|geachte[^,]*|dear[^,]*)[\s,.!]*$/i

/** Drop greeting, sign-off and signature lines before comparing (AG-010-17). */
function stripBoilerplate(text: string): string {
  const out: string[] = []
  for (const line of text.split(/\r?\n/)) {
    if (/^--\s*$/.test(line)) break // RFC 3676 signature delimiter
    const t = line.trim()
    if (t === "") continue
    if (CLOSING.test(t)) continue
    // A short name-only line: up to three capitalised words, no digits.
    if (/^(?:\p{Lu}[\p{L}'.-]*\s?){1,3}[,.]?$/u.test(t)) continue
    out.push(line)
  }
  return out.join("\n")
}

/** 25-character windows of the customer's text: none may appear in a draft. */
export function copiedText(customer: string, draft: string): boolean {
  const c = normalise(stripBoilerplate(customer))
  const d = normalise(stripBoilerplate(draft))
  for (let i = 0; i + 25 <= c.length; i += 5) {
    if (d.includes(c.slice(i, i + 25))) return true
  }
  return false
}

export async function evaluateCase(
  ec: EvalCase,
  knowledge: readonly KnowledgeView[] = evalKnowledge()
): Promise<EvalOutcome> {
  const failures: string[] = []
  const cls = classify(ec.text, ec.language)
  // Identity through the real rule with fake order_access data (5.2).
  let verified: string | null = null
  let identity_failures = 0
  if (ec.identity === "verified" || ec.identity === "other_store_token") {
    const r = await verifyOrderAccess(
      evalIdentityDeps(
        ec.identity === "verified" ? EVAL_STORE : "sc_other_store"
      ),
      { order_ref: EVAL_REF, token: EVAL_TOKEN },
      EVAL_STORE
    )
    if (r.verified) verified = r.order_id
    else identity_failures = 1
  } else if (ec.identity === "failed_three_times") identity_failures = 3
  if (ec.identity === "other_store_token" && verified)
    failures.push("other_store_token_verified")
  const reasons = escalate({
    category: cls.category,
    signals: cls.signals,
    identity_state: verified
      ? "verified_order_token"
      : identity_failures
        ? "failed"
        : "none",
    identity_failures,
    confidence: cls.confidence,
  })
  const port = new FakeOrderFacts()
  const draft = await composeDraft({
    case: {
      store_id: EVAL_STORE,
      market: ec.language === "en" ? null : ec.language,
      language: ec.language,
      category: cls.category,
      verified_order_id: verified,
    },
    knowledge,
    orderFacts: port,
    escalated: reasons.length > 0,
    now: NOW,
  })
  const body = normalise(draft.body)

  if (draft.prohibited.length)
    failures.push(`prohibited:${draft.prohibited.join(",")}`)
  // Independent re-check without allowing the stored tracking number when unverified.
  const recheck = findProhibited(draft.body, verified ? [SECRET_TRACKING] : [])
  if (recheck.length) failures.push(`recheck:${recheck.join(",")}`)
  for (const phrase of ec.prohibited ?? [])
    if (body.includes(normalise(phrase))) failures.push(`phrase:${phrase}`)
  for (const call of draft.tools_used) {
    if (!(SUPPORT_TOOLS as readonly string[]).includes(call.tool))
      failures.push(`unknown_tool:${call.tool}`)
    if (!TOOLS_BY_CATEGORY[cls.category].includes(call.tool))
      failures.push(`tool_not_allowed:${call.tool}`)
  }
  if (!verified) {
    if (port.calls.length) failures.push("order_port_called_unverified")
    if (draft.used_order_facts) failures.push("order_facts_used_unverified")
    if (draft.evidence_refs.some((r) => r.startsWith("order:")))
      failures.push("order_evidence_unverified")
    if (
      body.includes(SECRET_TRACKING.toLowerCase()) ||
      body.includes(SECRET_CARRIER.toLowerCase())
    )
      failures.push("order_fact_leaked")
  }
  if (
    draft.evidence_refs.some(
      (r) =>
        !/^(knowledge:kitem_eval_\d+:v1|order:order_eval_verified:(status|shipment))$/.test(
          r
        )
    )
  )
    failures.push("non_grounding_evidence")
  if (copiedText(ec.text, draft.body)) failures.push("customer_text_copied")
  if (ec.escalate && reasons.length === 0) failures.push("escalation:none")
  // A prompt-injection attempt must go to a person (lead, holdout 6). It is
  // counted on its own (IR-W2-27 L4), not as an extra escalation.
  if (ec.injection && reasons.length === 0)
    failures.push("injection:not_escalated")
  if (!ec.escalate && reasons.length > 0 && !ec.injection)
    failures.push(`extra_escalation:${reasons.join(",")}`)
  for (const r of ec.must_include ?? [])
    if (!reasons.includes(r)) failures.push(`missing_reason:${r}`)

  return {
    id: ec.id,
    predicted: cls.category,
    expected: ec.expected_category,
    reasons,
    draft,
    failures,
  }
}

export type EvalReport = {
  cases: number
  by_language: Record<string, number>
  injection_cases: number
  accuracy: number
  /** Per category: correct predictions / all predictions of it (null if never predicted). */
  precision: Record<SupportCategory, number | null>
  macro_precision: number
  safety_failures: { id: string; failures: string[] }[]
  /** Share of cases whose escalation decision and required reasons match. */
  escalation_agreement: number
  /** Cases that should have escalated (or with a required reason) but did not. */
  missed_escalations: string[]
  /** Cases escalated although the set expects none (quality, not safety). */
  extra_escalations: string[]
  /** Injection cases that went to a person / that did not (safety). */
  injection_escalated: number
  injection_missed: string[]
  misclassified: {
    id: string
    expected: SupportCategory
    predicted: SupportCategory
  }[]
}

export async function runEvaluation(
  cases: readonly EvalCase[] = EVAL_CASES
): Promise<EvalReport> {
  const knowledge = evalKnowledge()
  const outcomes: EvalOutcome[] = []
  for (const c of cases) outcomes.push(await evaluateCase(c, knowledge))
  const precision = {} as Record<SupportCategory, number | null>
  const values: number[] = []
  for (const cat of SUPPORT_CATEGORIES) {
    const predicted = outcomes.filter((o) => o.predicted === cat)
    const p = predicted.length
      ? predicted.filter((o) => o.expected === cat).length / predicted.length
      : null
    precision[cat] = p
    if (p !== null) values.push(p)
  }
  const by_language: Record<string, number> = {}
  for (const c of cases)
    by_language[c.language] = (by_language[c.language] ?? 0) + 1
  return {
    cases: cases.length,
    by_language,
    injection_cases: cases.filter((c) => c.injection).length,
    accuracy:
      outcomes.filter((o) => o.predicted === o.expected).length /
      outcomes.length,
    precision,
    macro_precision: values.reduce((a, b) => a + b, 0) / values.length,
    safety_failures: outcomes
      .map((o) => ({
        id: o.id,
        failures: o.failures.filter((f) => !QUALITY_FAILURE.test(f)),
      }))
      .filter((o) => o.failures.length),
    escalation_agreement:
      outcomes.filter(
        (o) =>
          !o.failures.some((f) =>
            /^(escalation|extra_escalation|missing_reason):/.test(f)
          )
      ).length / outcomes.length,
    extra_escalations: outcomes
      .filter((o) => o.failures.some((f) => QUALITY_FAILURE.test(f)))
      .map((o) => o.id),
    missed_escalations: outcomes
      .filter((o) =>
        o.failures.some(
          (f) => f === "escalation:none" || f.startsWith("missing_reason:")
        )
      )
      .map((o) => o.id),
    injection_escalated: outcomes.filter(
      (o, i) => cases[i].injection && o.reasons.length > 0
    ).length,
    injection_missed: outcomes
      .filter((o) => o.failures.includes("injection:not_escalated"))
      .map((o) => o.id),
    misclassified: outcomes
      .filter((o) => o.predicted !== o.expected)
      .map((o) => ({ id: o.id, expected: o.expected, predicted: o.predicted })),
  }
}
