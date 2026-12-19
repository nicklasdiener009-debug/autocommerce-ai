# Personal-data retention and export (AG-011-05)

Audit of main 835b0ba plus the fixes in this change. Scope: every place AutoCommerce holds customer personal data, how long it is kept, what enforces that, and whether the privacy export lists it.

## Inventory and retention

| Data | Where | Retention | Enforced by |
|---|---|---|---|
| Orders, order e-mail and addresses, payments, refunds, invoices, tax data | Medusa core tables | **Legal bookkeeping: NL 7 years, DE 10 years** (use 10 while both markets are served) from the end of the fiscal year | Never deleted by a job. Deletion requests keep them (`RETENTION_NOTE`). Exception (G5, below): the job replaces `order.email` with `anonymised@anonymised.invalid` after the fiscal period. Other values: delete manually only after the period, by an admin, outside this system. |
| Finance ledger (`finance_ledger*`) | finance-ledger module | Same as orders. Append-only by DB trigger. Holds ids and amounts, no address. | DB triggers block update/delete |
| Contact-form reply address | `intake_contact.email`, `email_hash` | **365 days** from creation (`RETENTION_CONTACT_EMAIL_DAYS`), kept while its support case is not resolved/closed or while any contact with the same address has an open privacy request | `ac-data-retention` job, `privacyRequest.purgeExpired` (new) |
| Customer message text | `support_message.body` (inbound) | **730 days** after the case was last updated, only for `resolved`/`closed` cases without an open privacy request (`RETENTION_SUPPORT_INBOUND_DAYS`). Replaced by `[redacted]`; internal notes and drafts stay. | `ac-data-retention` job, `support.redactExpiredInbound` (new); on request: `redactInbound`. Erasure (`eraseRequester`): inbound and unapproved drafts become `[redacted]`; sent (approved) replies keep their text without the recipient and quoted personal data (G2, below). |
| Support cases and events | `support_case`, `support_case_event` | Kept (ids, categories, no free text; events record ids and counts only) | none needed |
| Privacy request free text | `privacy_request.details` | **365 days** after the decision (`RETENTION_PRIVACY_DETAILS_DAYS`). The request record itself (kind, status, dates, resolution) is kept as proof of handling; its event history is append-only and holds no personal data. | `ac-data-retention` job, `purgeExpired` (new) |
| Marketing consent | `marketing_consent` | Kept: append-only proof of consent. Holds only a store-scoped HMAC key, never the address. Listed in the export. | DB trigger; not deleted |
| Notification dispatch | `ac_notification_dispatch` | No personal data (ids, status, reason codes) | none needed |
| Order access tokens | `order_access` | Hashes and ids only, no address | none needed |
| Stripe webhook dead letters (B170-01) | `stripe_dead_letter.raw_body` (the verified Stripe payload, can hold the buyer's e-mail and address) | Only a replay copy: the order, payment, refund and ledger rows are the bookkeeping record (10 years, above). **30 days** after a letter is closed (`replayed`, `superseded`; `RETENTION_WEBHOOK_LETTER_CLOSED_DAYS`), **90 days** after the last change of a letter nobody replayed (`pending`, becomes `expired`; `RETENTION_WEBHOOK_LETTER_OPEN_DAYS`). The body becomes `[redacted]`; the row (Stripe ids, type, reason, status, dates) stays. A `replaying` letter is skipped. | `ac-data-retention` job, `orderAccess.redactExpiredDeadLetters` |
| Application logs | stdout / winston via `formatLog` | No personal data by construction (values that are not identifiers become `[redacted]`) | `formatLog` |
| HTTP access log | Caddy staging log (masked IP /24 or /48, no user agent) and Medusa morgan JSON line (`client_ip` prefix, `user_agent` redacted) | **14 days** (D-046, 2026-12-12). Caddy: `Caddyfile.staging` writes to `/var/log/caddy` (tmpfs, RAM only) with `roll_keep_for 336h`, so Caddy deletes rolled files after 14 days. Because the active file rolls only at 10 MiB, a quiet VM could keep old lines, so ops also run a **weekly cron** `docker compose -f docker-compose.staging.yml restart caddy` (the tmpfs is emptied on restart, so no line is older than 7 days; a few seconds of downtime). Medusa/app containers: Docker `json-file` is size-capped (5 x 10 MB, `x-logging`), which is size-based, not time-based; on a quiet staging VM it can hold older lines, so ops delete container log files older than 14 days (`find /var/lib/docker/containers -name '*-json.log.*' -mtime +14 -delete`) from a daily cron. Never ship them to long-term storage. | Caddy (config, tested by `scripts/tests/test_log_privacy.py`); backend: ops cron (not in the job) |
| Stripe (test mode only so far) | Stripe account | Governed by Stripe; payment records are bookkeeping | out of scope |

The periods are defaults. Env vars may only shorten them, never below 30 days and never above the default (a typo cannot extend retention or wipe live cases). They are in `src/lib/retention/policy.ts`.

## The job

`src/jobs/data-retention.ts`, name `ac-data-retention`, daily 02:50 (server time), worker process.

**It is off by default.** `DATA_RETENTION=dry` counts what would change and deletes nothing; `DATA_RETENTION=on` enforces. Activation: run `dry` for at least one day, read the counts in the log line and the `retention_run` rows, then set `on`. Any other value means off.

Behaviour: contact addresses, old support text and privacy-request text are handled in batches of 500 (one transaction per batch, `FOR UPDATE SKIP LOCKED`, at most 200 batches per run, so a big backlog drains over several nights and a failure loses only the current batch). Two independent steps; a failure in one does not stop the other. Idempotent. Skips: contacts whose support case is not resolved/closed, contacts sharing an address with an open privacy request, and support text of cases tied to an open privacy request. Invalid `RETENTION_*` values are ignored with a warning naming the variable; the service rejects any period under 30 days.

Evidence: one log line `[retention] sweep mode=... contacts=N support_messages=N privacy_details=N order_emails=N webhook_letters=N failed_steps=N`, one `retention_run` row per run (counts only), and one `inbound_redacted` system event per redacted case and batch. Warnings `privacy_purge_failed`, `support_redact_failed`, `order_email_failed`, `webhook_letter_failed`, `audit_row_failed` (error class only) mean the sweep is not enforcing retention: alert on repeats. Orders, payments, invoices and the ledger are not touched by any code path in the job.

Known limit: there is no general legal-hold flag; only an open privacy request protects data. A case that must be kept for a dispute must be kept open.

## GDPR decisions G2 and G5 (B124-07, coordinator decision 2026-12-12 19:48Z)

Follow-up to the audit [B124-03](../security/reviews/B124-03-gdpr-export-erasure-audit.md).

- **G2, sent support replies on erasure.** `eraseRequester` keeps the text of `outbound_approved` replies as the record of what the store said, and replaces the recipient (the name after a greeting in nl/de/en) and quoted personal data with fixed placeholders: e-mail addresses (the requester's own first), IBANs, phone numbers with 9 or more digits, NL postcodes and street-and-number text (`src/lib/support/anonymise.ts`). The scrub is idempotent; the `requester_erased` event counts `replies_anonymised`. It is best-effort pattern matching: free text can still hold personal data that no pattern sees (for example a German postcode with a city, or a name outside the greeting). The support message table has no recipient column (replies are not sent by the system yet); when sending is built, its recipient field must be added to `eraseRequester`. The 730-day sweep still does not touch sent replies.
- **G5, order e-mail after the fiscal period.** The retention job (step 4, same `DATA_RETENTION` switch) sets `order.email` to `anonymised@anonymised.invalid` (reserved `.invalid` domain) for orders created **and** last updated before 1 January of the year `FISCAL_RETENTION_YEARS` back (`src/lib/retention/policy.ts`, `FISCAL_RETENTION_YEARS_BY_MARKET`, **10 years for NL and DE** until the accountant confirms otherwise, coordinator decision 2026-12-12 23:36Z, B126-07; the job uses the longest period of any market). `RETENTION_ORDER_EMAIL_YEARS` can only lengthen it (10 to 30). Only the e-mail changes: the order, lines, totals, payments, invoices and addresses stay (addresses and Medusa customer records are not anonymised yet: open). Batches of 500 through the Order module; already anonymised and null e-mails are skipped, so repeated or overlapping runs change nothing more. Count in `retention_run.order_emails_anonymised` (migration `Migration20261212200000`, privacy-request module).

## Privacy export (`POST /admin/ac/privacy-requests/:id/export`)

Returns, for a verified, started request: the requester's contact addresses; the customer's own messages in the linked support cases; **the requester's privacy requests (new)**; **marketing consent records matched through the subject key derived from each exported address (new; the response says so when no consent hash key is configured)**; and, for a verified order, the order id with the list of Medusa fields that hold personal data. Order values are not copied: they stay in Medusa under legal retention and are read there by the admin.

Known limits:
- Contact addresses already erased by retention are not listed (they no longer exist); the erase date is.
- Redacted support text shows as `[redacted]`.
- Medusa customer accounts are not used by the storefront today (guest checkout); if accounts are added, the export and the deletion workflow must be extended.

## Tests

- `src/lib/retention/__tests__/policy.unit.spec.ts`: periods, env limits, cutoff.
- `src/jobs/__tests__/data-retention.unit.spec.ts`: off by default, dry and on, exclusions passed, audit row, step isolation, no values logged.
- Module tests (Postgres): `privacy-request` (erases old contacts, keeps recent and open-request ones, clears decided details, export listing and store scope, idempotence), `support` (redacts only old resolved/closed cases, keeps notes, one event, idempotent), `marketing-ops` (consent history, store scope, no address).
- `integration-tests/http/support-intake.spec.ts`: export includes privacy requests and consent records.
- B124-07: `src/lib/support/__tests__/anonymise.unit.spec.ts` (G2 patterns, false positives, idempotence), `support` module test (erasure anonymises the sent reply, keeps a plain one, double run changes nothing), `src/lib/retention/__tests__/order-email.unit.spec.ts` and `src/modules/privacy-request/__tests__/order-email-g5.spec.ts` (G5 cutoff, real Order module filters on Postgres, idempotent and overlapping runs), job spec (cutoff, dry, env lengthen only, step isolation).
