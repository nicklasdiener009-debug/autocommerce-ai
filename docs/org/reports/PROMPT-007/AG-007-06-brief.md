# Agent brief: AG-007-06 (Backend: import does not link drafts to a store)

Status: ready to dispatch (wave 1 merged)
Owner: CEO

Prompt: PROMPT-007 · Task: wave 2 task F of the [implementation plan](implementation-plan.md) · Model: sonnet (`backend-worker`) · Permission level: C1

## Objective and context
The catalogue import links every new draft to its configured sales channel (`src/modules/catalogue-import/lib/apply.ts`, `sales_channels: [{ id: ctx.targets.sales_channel_id }]`). `product.status` is one field for all stores, so once a product is published for store B it would also appear in the import's store A without A's approval ([spike](multi-store-pricing-spike.md) section 4.1). The publish job (wave 3) also removes such links, but drafts should not carry them in the first place.

## Task
New drafts are created without a sales channel link. The existing import path that publishes directly (`target_status: "published"`, PROMPT-003, the demo catalogue) keeps linking to its configured channel at the publish step, so the demo store and storefront behave as today. Never call `updateProductsWorkflow` with `sales_channels` (it replaces all links).

## Deliverables (exact paths)
`apps/backend/src/modules/catalogue-import/**`, `apps/backend/integration-tests/http/catalogue-import.spec.ts`

## Acceptance criteria
1. An imported draft has no sales channel link; an import that publishes links only its configured channel and leaves other channels' links untouched.
2. Re-running an import is still idempotent and adds no link to a draft.
3. All existing catalogue-import tests and the storefront E2E stay green, adjusted only for the draft-link change.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.2; spike section 4.1
- `src/modules/catalogue-import/lib/apply.ts`, `lib/state.ts`

## Allowed changes
Only the deliverables.

## Security restrictions
C1; no production access, spending or external messages.

## Git instructions
Start from `main` after PR 92; push branch `claude/prompt-007-w2-f`; no PR, no merge.

## Testing requirements
`backend-worker` gate plus `test:integration:http` for `catalogue-import.spec.ts`.

## Report
[completion-report.md](../../templates/completion-report.md) format; head SHA, gate results.

## Change log
- 2026-12-11 CEO (lead session, thread 3): created.
