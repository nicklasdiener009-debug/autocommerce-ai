# Personal-data retention and export (AG-011-05)

Audit of main 835b0ba plus the fixes in this change. Scope: every place AutoCommerce holds customer personal data, how long it is kept, what enforces that, and whether the privacy export lists it.

## Inventory and retention

| Data | Where | Retention | Enforced by |
|---|---|---|---|
| Orders, order e-mail and addresses, payments, refunds, invoices, tax data | Medusa core tables | **Legal bookkeeping: NL 7 years, DE 10 years** (use 10 while both markets are served) from the end of the fiscal year | Never deleted by a job. Deletion requests keep them (`RETENTION_NOTE`). Delete manually only after the period, by an admin, outside this system. |
| Finance ledger (`finance_ledger*`) | finance-ledger module | Same as orders. Append-only by DB trigger. Holds ids and amounts, no address. | DB triggers block update/delete |
| Contact-form reply address | `intake_contact.email`, `email_hash` | **365 days** from creation (`RETENTION_CONTACT_EMAIL_DAYS`) unless a privacy request about it is still open | `ac-data-retention` job, `privacyRequest.purgeExpired` (new) |
| Customer message text | `support_message.body` (inbound) | **730 days** after the case was last updated, only for `resolved`/`closed` cases (`RETENTION_SUPPORT_INBOUND_DAYS`). Replaced by `[redacted]`; internal notes and drafts stay. | `ac-data-retention` job, `support.redactExpiredInbound` (new); on request: `redactInbound` |
| Support cases and events | `support_case`, `support_case_event` | Kept (ids, categories, no free text; events record ids and counts only) | none needed |
| Privacy request free text | `privacy_request.details` | **365 days** after the decision (`RETENTION_PRIVACY_DETAILS_DAYS`). The request record itself (kind, status, dates, resolution) is kept as proof of handling; its event history is append-only and holds no personal data. | `ac-data-retention` job, `purgeExpired` (new) |
| Marketing consent | `marketing_consent` | Kept: append-only proof of consent. Holds only a store-scoped HMAC key, never the address. Listed in the export. | DB trigger; not deleted |
| Notification dispatch | `ac_notification_dispatch` | No personal data (ids, status, reason codes) | none needed |
| Order access tokens | `order_access` | Hashes and ids only, no address | none needed |
| Application logs | stdout / winston via `formatLog` | No personal data by construction (values that are not identifiers become `[redacted]`) | `formatLog` |
| HTTP access log | Medusa morgan JSON line with `client_ip`, `user_agent` | **Open gap (observability G4):** rotation (5 x 10 MB) keeps days, but no written period and no field removal. Needs an owner decision: drop or anonymise the IP, or document 30 days. | not yet enforced |
| Stripe (test mode only so far) | Stripe account | Governed by Stripe; payment records are bookkeeping | out of scope |

The periods are defaults. Env vars may only shorten them, never below 30 days and never above the default (a typo cannot extend retention or wipe live cases). They are in `src/lib/retention/policy.ts`.

## The job

`src/jobs/data-retention.ts`, name `ac-data-retention`, daily 03:30 (server time), runs in the worker process. Two independent steps (a failure in one does not stop the other), idempotent, store-agnostic. It logs only counts: `[retention] sweep contacts_erased=N support_messages_redacted=N privacy_details_cleared=N` and, on failure, `privacy_purge_failed` or `support_redact_failed` with the error class name. It writes one `inbound_redacted` system event per redacted case. Orders, payments, invoices and the ledger are not touched by any code path in the job.

Operations: check the daily log line after deployment; a persistent `*_failed` warning means the sweep is not enforcing retention. To run once by hand, call `runRetention(container)` from a script.

## Privacy export (`POST /admin/ac/privacy-requests/:id/export`)

Returns, for a verified, started request: the requester's contact addresses; the customer's own messages in the linked support cases; **the requester's privacy requests (new)**; **marketing consent records matched through the subject key derived from each exported address (new; the response says so when no consent hash key is configured)**; and, for a verified order, the order id with the list of Medusa fields that hold personal data. Order values are not copied: they stay in Medusa under legal retention and are read there by the admin.

Known limits:
- Contact addresses already erased by retention are not listed (they no longer exist); the erase date is.
- Redacted support text shows as `[redacted]`.
- Medusa customer accounts are not used by the storefront today (guest checkout); if accounts are added, the export and the deletion workflow must be extended.

## Tests

- `src/lib/retention/__tests__/policy.unit.spec.ts`: periods, env limits, cutoff.
- `src/jobs/__tests__/data-retention.unit.spec.ts`: schedule, cutoffs passed, step isolation, no values logged.
- Module tests (Postgres): `privacy-request` (erases old contacts, keeps recent and open-request ones, clears decided details, export listing and store scope, idempotence), `support` (redacts only old resolved/closed cases, keeps notes, one event, idempotent), `marketing-ops` (consent history, store scope, no address).
- `integration-tests/http/support-intake.spec.ts`: export includes privacy requests and consent records.
