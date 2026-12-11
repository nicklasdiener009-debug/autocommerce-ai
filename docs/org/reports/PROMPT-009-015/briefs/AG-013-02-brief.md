# AG-013-02 brief: marketing plans, consent, attribution, ad budgets, optimisation

Status: authoritative
Owner: CEO

Stage PROMPT-013 (owner prompt sections 63, 66, 68-72). Rules: [common](AG-0915-00-common-rules.md) and [wave 2 addendum](AG-0915-W2-common-addendum.md). Risk: high (consent, spend). Reviewer: Opus. Checklist rows: P013-04..P013-09.

## Goal
Marketing that is tied to validated, profitable products, respects consent before anything is sent, keeps provider-reported conversions apart from verified orders, and spends only through governed budgets (all mock in this programme).

## Contract
Sections 1-3, 2.4, 2.5, 6.1-6.4 (`campaign.activate`, budget `advertising`, level 0), 8.1 (use `src/lib/marketing-channels` and its mock adapters; do not change them), 8.3, 11; [product-lifecycle.md](../../../../architecture/product-lifecycle.md) 8.1-8.2 (PROMPT-008 measurement and campaign records; extend, do not duplicate).

## Owned paths
`apps/backend/src/modules/marketing-ops/` (models `marketing_plan`, `campaign`, `marketing_consent`, `suppression`, `provider_conversion`, `creative`), `apps/backend/src/lib/marketing-ops/`, `apps/backend/src/workflows/marketing-ops/`, `apps/backend/src/jobs/marketing-ops-*.ts`, `apps/backend/src/api/admin/ac/marketing/`, `integration-tests/http/marketing-ops.spec.ts`.

## Deliverables
1. Plans only for products that passed validation and have a profitability estimate; plan shows break-even CAC and ROAS from `src/lib/pricing`.
2. Campaign storage driving the 8.1 state machine with mock adapters; activation and budget changes through governance with params bound; delayed spend handled (reservation confirmed later; overrun opens `budget_overrun`); budget drift uses `detectBudgetDrift`.
3. Consent: marketing consent separate from transactional notices; an order is never consent; suppression and unsubscribe checked before any send; double opt-in record; email sends mock only.
4. Creatives with provenance (source facts, who approved); claims checked against product facts, no invented reviews or ratings.
5. Attribution: provider-reported conversions stored apart from verified paid orders, deduplicated by order, never called causal.
6. Optimisation recommendations and experiment designs as proposals only.
7. Tests: unit, module, HTTP.

## Out of scope
Real ad platforms or email providers, storefront UI.
