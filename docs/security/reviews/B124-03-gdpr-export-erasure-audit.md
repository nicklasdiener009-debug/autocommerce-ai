# B124-03 GDPR export and erasure audit

Status: DRAFT (2026-12-12). Not legal advice; legal questions go to the lawyer and accountant.
Owner: CEO session (security); base `claude/prompt-009-015-wave-2c` cde49bd.

Method: code read of `lib/retention/policy.ts`, `jobs/data-retention.ts`, `modules/privacy-request`, `modules/support/service.ts` (`eraseRequester`, `redactExpiredInbound`), admin routes `privacy-requests/[id]/export` and `complete`, `lib/privacy`, `modules/notifications`. No Postgres in this container: module storage specs were not run.

## What works
- Orders, payments, refunds, invoices and the ledger are never touched by erasure or the retention job (policy.ts header; `complete` route). Order personal fields are listed in the export, values stay in Medusa.
- Erasure redacts inbound and unapproved draft text (including soft-deleted rows) of intake and sender-hash-matched cases, clears `sender_email_hash`, runs twice and retries on `erasure_targets_changed`. Covered by `storage.spec.ts` and `action-routes.unit.spec.ts`.
- Logs: access log IP is truncated, user agent redacted; `redactPersonalText` strips e-mail, IP and user agent; notification dispatch rows hold no address (`notification-dispatch.ts`); `last_error` is a code only.
- Retention periods are floors-and-ceilings checked (policy.ts); the job is off unless `DATA_RETENTION=on`.

## Gaps
| # | Gap | Severity | Status |
|---|---|---|---|
| G1 | Export left out replies actually sent to the requester (`outbound_approved`); they can repeat the requester's data (access-right completeness). | Medium | FIXED: export adds `outbound_messages` per case; test updated (drafts and notes still excluded). |
| G2 | Erasure and the 730-day sweep keep `outbound_approved` text ("approved stays" is pinned in `storage.spec.ts`). A sent reply that quotes a phone number or address survives erasure. Not changed: it needs a decision (keep as record of what was sent vs redact). | Medium | OPEN, owner/lawyer decision; if redaction is chosen, add `outbound_approved` to the update in `eraseRequester` and to `dueInbound`, and flip the pinned test. |
| G3 | Export has no explicit statement for stores where no consent hash key exists beyond `consent_records_note`; consent subject keys are hashes, so erasure of consent history is by design not done (suppression list must persist). | Low | Documented only. |
| G4 | Retention doc and policy header say orders are kept "NL: 7 years, DE: 10 years". German retention periods for accounting documents changed in 2025; confirm both periods and the invoice/order split with the accountant before relying on them. | Low | OPEN, accountant (add to owner checklist C3/C4). |
| G5 | Customer e-mail also lives in Medusa (order, customer-facing e-mail address in order notifications read at send time). There is no admin erasure or anonymisation path for it after the fiscal period; nothing deletes it when the period ends. | Medium | OPEN, needs a design: anonymise `order.email` and addresses after the fiscal period, never before. |
| G6 | Third-party processors (SMTP relay, Stripe) keep their own copies; no erasure request flow to them is documented. | Low | OPEN, runbook note for the owner. |

## Tests
- `action-routes.unit.spec.ts` export test now asserts sent replies are exported and drafts, notes and internal fields are not (35/35 privacy-request route tests pass; run: `npx jest src/api/admin/ac/privacy-requests`).
- Not run: full suite, HTTP and Postgres module specs.
