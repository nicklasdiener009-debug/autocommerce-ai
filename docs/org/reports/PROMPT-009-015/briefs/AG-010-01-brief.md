# AG-010-01 brief: customer service core

Status: authoritative
Owner: CEO

Stage PROMPT-010 (owner prompt sections 28-37). Common rules: [AG-0915-00-common-rules.md](AG-0915-00-common-rules.md). Risk: high (customer data, identity, prompt injection). Reviewer: independent Opus review. Checklist rows: P010-01..P010-09.

## Goal
Support cases per store, safe identity rules, an approval-controlled versioned knowledge base, deterministic classification and escalation in Dutch, German and English, grounded response drafts that never invent facts or promise money, and an evaluation set that proves it, all without any AI call.

## Contract
[commerce-operations.md](../../../../architecture/commerce-operations.md) sections 1-3, 5.1-5.5, 6.1 (`support.draft`, `customer_message.send`, `refund.request`), 11; [product-lifecycle.md](../../../../architecture/product-lifecycle.md) section 6 (AI abstraction, stays disabled).

## Owned paths
`apps/backend/src/modules/support/` (models `support_case`, `support_message`, `support_case_event`, `knowledge_item`, one migration set, service), `apps/backend/src/lib/support/` (`classify.ts`, `escalate.ts`, `draft.ts`, `identity.ts`, `tools.ts`, `eval/`), `apps/backend/src/api/admin/ac/support/`, `apps/backend/integration-tests/http/support.spec.ts`, plus your wiring commit.

## Deliverables
1. Module as 5.1 and 5.3: store-scoped queries everywhere, append-only case events, knowledge versions (approve is admin user only; only approved, effective, unexpired items ground drafts).
2. Identity as 5.2 (v1.1): in the route or a workflow step (app container) call `order_access.resolveAccess(order_ref, token)` (read only; never re-implement or edit it), map the returned cart to the order through Medusa as the guarded status route does, and pass the verified order id into your service. Three failures escalate. A test proves an order number alone yields no order facts.
3. Classifier and escalation as 5.4 with keyword and pattern rule tables per language; unit tests per category and language.
4. Drafts as 5.4: a template composer over approved knowledge and verified order facts (order status, shipment status and tracking only if stored by `supplier_order` later; until then through a small `OrderFactsPort` interface you define in `src/lib/support/tools.ts` with a fake in tests). Each draft lists evidence refs. A fixed tool set per category; customer text never chooses a tool. Drafts are `outbound_draft`; approval (admin user) marks `outbound_approved`; sending is not built (governance action `customer_message.send` stays level 0).
5. Evaluation set as 5.5 (at least 60 synthetic cases across nl, de, en with injection attempts) and a test that fails on any prohibited content, action or leaked order fact; report precision of the classifier on the set.
6. Admin routes under `/admin/ac/support`: cases list/read/create (admin, for manual intake), add internal note, classify, generate draft, approve draft (admin user), escalate, knowledge list/create draft/approve (admin user)/retire. Store isolation tested.
7. Tests: unit, module integration, HTTP spec including API-key 403.

## Out of scope
Public intake route and e-mail channel (AG-010-02), sending messages, any AI provider, refunds.

## Base
Branch `task/AG-010-01-support` from `claude/prompt-009-015-phase-zero` (head named in the lead's message).
