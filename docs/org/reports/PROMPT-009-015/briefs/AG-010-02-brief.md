# AG-010-02 brief: support intake, analytics and privacy requests

Status: authoritative
Owner: CEO

Stage PROMPT-010 (owner prompt sections 28, 37). Rules: [common](AG-0915-00-common-rules.md) and [wave 2 addendum](AG-0915-W2-common-addendum.md). Risk: medium. Reviewer: Opus. Checklist row: P010-10.

## Goal
Customers can reach support from the storefront safely, the owner sees honest support analytics, and privacy requests follow a tracked workflow.

## Contract
Sections 1-3, 5.1-5.5 (use the `support` module service; do not change it), 2.4, 11.

## Owned paths
`apps/backend/src/api/store/ac/support/` (contact route), `apps/backend/src/lib/support-intake/`, `apps/backend/src/lib/support/analytics.ts` (new file only), `apps/backend/src/modules/privacy-request/`, `apps/backend/src/api/admin/ac/privacy-requests/`, `integration-tests/http/support-intake.spec.ts`.

## Deliverables
1. Store route `POST /store/ac/support/contact`: publishable key decides the store, zod-validated body, size limits, rate limit per IP and per email hash, honeypot field, no account needed (D-016), creates a case through the support service; the response never says whether an order or email exists.
2. Analytics over support cases: volume by category and language, time to first response, escalation rate, draft approval rate, all labelled per contract 2.5; no personal data in output.
3. Privacy requests (access, deletion, correction): record, verify through guest order access token, due date (30 days), admin workflow, no automatic deletion of orders (legal retention noted); export is a listing of stored fields, generated on request, never emailed automatically.
4. Templates nl-NL, de-DE, en for the acknowledgement (sent only behind governance `customer_message.send`; tests use the test transport).
5. Tests: unit, module, HTTP spec (rate limit, store isolation, no enumeration).

## Out of scope
Classifier changes (AG-010-01 owns `src/lib/support/` except your analytics file), storefront UI (later frontend task).
