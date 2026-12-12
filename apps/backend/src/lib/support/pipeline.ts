import { SupportError } from "../../modules/support/errors"
import type SupportModuleService from "../../modules/support/service"
import type {
  CaseRow,
  MessageRow,
  SupportActor,
} from "../../modules/support/service"
import { CLASSIFIER_VERSION, classify } from "./classify"
import { composeDraft, templateId, templateVariant, type Draft } from "./draft"
import { escalate, MAX_IDENTITY_FAILURES } from "./escalate"
import { verifyOrderAccess, type IdentityDeps } from "./identity"
import type { OrderFactsPort } from "./tools"

/**
 * Support pipeline steps the admin routes run in the app container
 * (commerce-operations.md 5.2-5.4). The module stores; these functions
 * decide, with only code-defined rules: customer text is classified and
 * otherwise never read, and it never selects a tool, template or action.
 */

export type SupportStore = Pick<
  SupportModuleService,
  | "inboundText"
  | "recordClassification"
  | "draftContext"
  | "approvedKnowledge"
  | "addDraft"
  | "getCase"
  | "recordIdentity"
>

/** Classifies the case's inbound text and escalates on the rules of 5.4. */
export async function classifyCase(
  store: SupportStore,
  store_id: string,
  case_id: string,
  actor: SupportActor
): Promise<CaseRow> {
  const { case: c, text } = await store.inboundText(store_id, case_id)
  const result = classify(text, c.language)
  const reasons = escalate({
    category: result.category,
    signals: result.signals,
    identity_state: c.identity_state,
    identity_failures: c.identity_failures,
    sender_matches_order: c.sender_matches_order,
    confidence: result.confidence,
  })
  return store.recordClassification(
    store_id,
    case_id,
    { ...result, classifier_version: CLASSIFIER_VERSION },
    reasons,
    actor
  )
}

export type GeneratedDraft = {
  message: MessageRow
  case: CaseRow
  missing_knowledge: string[]
  knowledge_conflicts: string[]
}

/**
 * Composes and stores a draft for a classified case. Order facts are read
 * only for the order identity verification stored on the case. A draft with
 * prohibited content is refused (409 `draft_blocked`) and not stored.
 */
export async function generateDraft(
  store: SupportStore,
  orderFacts: OrderFactsPort,
  store_id: string,
  case_id: string,
  actor: SupportActor,
  now: Date = new Date()
): Promise<GeneratedDraft> {
  const ctx = await store.draftContext(store_id, case_id)
  const c = ctx.case
  if (!c.category)
    throw new SupportError(
      "case_not_classified",
      409,
      "classify the case before drafting"
    )
  if (c.status === "closed")
    throw new SupportError("case_closed", 409, "support case is closed")
  const knowledge = await store.approvedKnowledge(store_id, c.language)
  // A locked identity (identity_uncertain) gives no order facts, even when an
  // earlier attempt verified an order (SEC-0915-06).
  const verified_order_id =
    c.identity_state === "verified_order_token" &&
    !c.escalation_reasons.includes("identity_uncertain")
      ? c.order_id
      : null
  const reasonsFor = (d: Draft | null) =>
    escalate({
      category: c.category,
      signals: c.signals,
      identity_state: c.identity_state,
      identity_failures: c.identity_failures,
      sender_matches_order: c.sender_matches_order,
      confidence: c.confidence ?? "low",
      knowledge_conflicts: d?.knowledge_conflicts ?? [],
      rejected_drafts: ctx.rejected_drafts,
      repeated_template: ctx.template_ids.includes(
        templateId(
          c.category!,
          c.language,
          templateVariant(c.category!, verified_order_id)
        )
      ),
    })
  const compose = (escalated: boolean) =>
    composeDraft({
      case: {
        store_id,
        market: c.market,
        language: c.language,
        category: c.category!,
        verified_order_id,
      },
      knowledge,
      orderFacts,
      escalated,
      now,
    })
  const already = c.status === "escalated"
  let draft = await compose(already || reasonsFor(null).length > 0)
  const reasons = reasonsFor(draft)
  if (!already && reasons.length > 0 && reasonsFor(null).length === 0)
    draft = await compose(true)
  if (draft.prohibited.length)
    throw new SupportError(
      "draft_blocked",
      409,
      `draft refused: ${draft.prohibited.join(", ")}`
    )
  const stored = await store.addDraft(
    store_id,
    case_id,
    {
      body: draft.body,
      template_id: draft.template_id,
      evidence_refs: draft.evidence_refs,
      tools_used: draft.tools_used,
    },
    reasons,
    actor
  )
  return {
    ...stored,
    missing_knowledge: draft.missing_knowledge,
    knowledge_conflicts: draft.knowledge_conflicts,
  }
}

/**
 * Checks a guest order reference and token for a case (5.2) and records the
 * outcome. The case is looked up first, so a case of another store is 404
 * before `order_access` is asked. The token is never stored or logged.
 */
export async function verifyCaseIdentity(
  store: SupportStore,
  deps: IdentityDeps,
  store_id: string,
  case_id: string,
  input: { order_ref: string; token: string },
  actor: SupportActor
): Promise<{ verified: boolean; case: CaseRow }> {
  const c = await store.getCase(store_id, case_id)
  // After repeated failures nobody may keep trying. Other identity
  // escalations (sender mismatch, text) do not lock (IR-W2-27 M3); their
  // order facts stay withheld while the case carries identity_uncertain.
  if (c.identity_failures >= MAX_IDENTITY_FAILURES)
    throw new SupportError(
      "identity_locked",
      409,
      "identity checks are locked after repeated failures; a person handles this case"
    )
  const result = await verifyOrderAccess(deps, input, store_id)
  const updated = await store.recordIdentity(
    store_id,
    case_id,
    result.verified
      ? {
          verified: true,
          order_id: result.order_id,
          order_email_hash: result.order_email_hash,
        }
      : { verified: false },
    actor
  )
  // This attempt's result, not the case state: a wrong token on an already
  // verified case answers false (F3).
  return { verified: result.verified, case: updated }
}
