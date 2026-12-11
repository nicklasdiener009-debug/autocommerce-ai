# AG-015-01 brief: owner control centre (Medusa admin extensions)

Status: authoritative
Owner: CEO

Stage PROMPT-015 (owner prompt section 89). Rules: [common](AG-0915-00-common-rules.md) and [wave 2 addendum](AG-0915-W2-common-addendum.md) (base and interface rules apply to wave 3 too). Risk: medium. Reviewer: Opus plus UI review. Checklist row: P015-02.

## Goal
One place in Medusa admin where the owner sees and controls operations, where every control either works through a real route or is visibly marked unavailable, never a fake button.

## Contract
Sections 1-3, 2.5 (labels shown as they are), 4.6, 4.7, 5, 6.3-6.5, 10, 12.

## Owned paths
`apps/backend/src/admin/routes/control-centre/**`, `apps/backend/src/admin/widgets/ac-*.tsx`, `apps/backend/src/admin/lib/ac-*.ts`, `apps/backend/src/admin/i18n/` (new keys only; nl, de, en), tests beside them. Read `apps/backend/src/admin/README.md` and Medusa admin extension docs first.

## Deliverables
1. Pages: overview (business state, freshness and labels), exceptions queue (list, acknowledge, resolve), approvals (pending action approvals with redacted params, approve or reject as a signed-in user), budgets and reservations (incl. overruns), pauses (global, store, category switches with confirmation), supplier orders (status, reconcile), finance (ledger, reconciliation runs, CSV export), support (cases, drafts awaiting approval).
2. Wave 1 routes exist now (finance, exceptions, governance, support, supplier-orders). Wave 2 routes (post-purchase, order-ops, pricing, marketing, stores, commerce-ceo) arrive later: build their pages behind a capability check that calls the route and shows "not available yet" on 404, so the page works before and after they merge.
3. Every destructive or financial control asks for confirmation and shows the exact parameters sent; no control bypasses governance (the UI only calls existing admin routes).
4. Accessibility: keyboard navigable, labels, contrast; nl/de/en strings.
5. Tests: unit tests for the data hooks and capability check; a build check (`pnpm build` of the admin, or the repo's admin build command) passes.

## Out of scope
New backend routes (ask the lead), storefront changes.
