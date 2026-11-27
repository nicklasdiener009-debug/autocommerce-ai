# PROMPT-003 final report: Catalogue Operations, Private Staging and Checkout Hardening

Status: final
Owner: CEO (PROMPT-003)

Date: 2026-11-27. All times are UTC. The primary execution record is the [PROMPT-003 checklist](https://claude.ai/artifact/TD9jjhXS5PV5cZZ4ZMB5e9). This report links to it and does not replace it.

Evidence labels:
- **CEO-verified:** the CEO ran it, or read the primary output (code, CI check runs, diffs).
- **Agent-reported:** a workstream or review agent reported it, and the CEO checked it only indirectly.
- **Isolated:** tested with fixtures, unit tests or integration tests, without real Stripe or a real server.
- **End to end:** tested through the browser against real Stripe TEST mode in CI.
- **Proposed:** designed but not implemented.
- **Blocked:** cannot run because a prerequisite is missing.
- **Awaiting owner:** needs an owner decision.

## A. Executive summary
PROMPT-003 delivered three of its four workstreams on `main`. Workstream A (Oracle staging) is **Blocked**: on 2026-11-27 at 14:37 the owner chose "Not now" for the Oracle VM (D-024).

- **Catalogue ingestion (B): delivered.** An admin-only CSV/JSON import with preview by default, explicit apply, confirm-updates and publish flags, per-source locking, idempotent re-runs, NL/DE content through the Translation Module, and stored run reports. There is no store route. (#31, CEO-verified code and CI; end to end through E2E.)
- **Guest order emails (C): delivered.** These are an NL/DE order confirmation, sent only from a verified captured payment, and an operational alert for unreconciled payments. Dispatch is idempotent with leased retries, and the local test mechanism is Mailpit. (#30, #37, CEO-verified code and CI; Isolated for delivery, because no SMTP server was reachable outside CI.)
- **Checkout hardening (D): delivered.** AG6-03 cart binding, AG6-04 session-reuse checks, AG6-07 delayed-webhook tests and R-024 Redis rate limits are all done. The rate limits are tested across two backend processes and use the real client IP. (#28, #32, #34, CEO-verified; the payment paths are end to end.)
- **Staging (A): designed, hardened and smoke-tested in an amd64 cloud container (Isolated, agent-reported).** It is not deployed. R-014 (the Oracle Ampere run) stays open. Every owner answer needed for a later deployment is recorded (D-024 to D-027).
- **Reviews:** an independent security review, a code review, and an architecture and QA review. None found anything critical or high. Every medium finding is fixed (see M).
- **Merges:** 12 PRs into `main` under D-019 (see G-03 log in section P), each with green CI on the exact head.

Readiness: **READY WITH DISCLOSED EXCEPTIONS** (section S). Staging deployment and the Ampere run are owner-blocked. Nothing is deployed. Stripe stays in TEST mode. No real customer data is used.

## B. Starting-state audit
Full record: [initial-state-audit.md](initial-state-audit.md) (CEO-verified).
- `main` was `1780aae` with CI run 96 green and no open PRs. The PROMPT-002 code was all present: the stripe-checkout provider, the order-access module, the start and status routes, the guards and the seed.
- The carried-in items AG6-03, AG6-04, AG6-07, R-024 and R-014 were all still relevant. Image trimming was assessed at about 5% gain and skipped under D-023 (checklist D5-01).
- No infrastructure access was visible: no OCI, domain, bucket or email account. The cloud sandbox blocks `api.stripe.com`, so real Stripe runs only in GitHub Actions.
- Claude Code CLI 2.1.332 is installed in the CEO container and was confirmed logged in at 14:31 (CEO-verified). The work ran as project threads (D-015) instead, so no CLI work is claimed (checklist G-02).

## C. Catalogue ingestion implementation
Contract: [catalogue-import.md](../../../architecture/catalogue-import.md) v1.1. Report: [AG-003-02-report.md](AG-003-02-report.md). PR [#31](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/31), merged as `6e77138`.
- **Module and entry points.** The `catalogue_import` module lives in `apps/backend/src/modules/catalogue-import/`. Entry points are the CLI `catalogue:import` and the admin API `POST /admin/ac/catalogue-import`, `GET /admin/ac/catalogue-import/runs` and `GET /admin/ac/catalogue-import/runs/:id[?format=csv]`. There is no `/store` route. (CEO-verified by reading the code.)
- **Flow.** Parse (an RFC 4180 CSV reader with no dependency, plus JSON), then strict zod validation with per-record errors, then a pure planner, then apply through the standard Medusa core workflows, then a stored report. Nothing is deleted: variants missing from the feed are reported as `not_in_feed`. (CEO-verified code; Isolated via integration tests.)
- **Safety.** Admin authentication is required (401 without it or with a store key). Other limits: a 6 MB body limit, a per-IP rate limit that fails closed, CSV formula neutralising on export, and an image host allow-list that stores references only and never downloads. Logs carry no product payloads. (CEO-verified code; security review AG-003-05.)
- **Images (B6).** References are allow-listed and stored. The storefront still renders only `/demo/*.svg`, so remote images are not shown yet (R-030).
- **No admin UI.** The prompt allows a controlled API or command first. An admin widget is a v2 candidate.

## D. Import schema and mapping
- **Fields.** The canonical schema covers external product ID, title, description, category, status, images, variant IDs and attributes, SKU, currency, price, availability, NL/DE content and source. See [catalogue-import.md](../../../architecture/catalogue-import.md), and [the samples](../../../../apps/backend/src/scripts/catalogue-samples/) for examples.
- **Ownership.** `product.external_id = "<source>:<external_id>"`, and an import touches only products it owns. Seed and admin products are read-only (`handle_taken`, `sku_taken` conflicts).
- **Protected fields.** Prices in other currencies or with price rules (`protected_prices`) are not touched. v1 does not change options (`options_changed` conflict).
- **Publishing.** A product stays draft until its stock and translations are written, and publishing comes last (AG7-02 fix). A feed that omits status keeps the current status (AG7-04 fix).
- **Content.** Base content is German, with `nl-NL` and `de-DE` in the Translation Module, as in the PROMPT-002 contract.

## E. Idempotency and error-handling results
These are integration tests in CI job `backend-integration` on the #31 head `dcfb40e`, green (CEO read the check runs; Isolated):
- The first apply creates; a repeated identical apply does nothing (`unchanged`, `applied 0`).
- A stock-only change is applied as minor. A price or content change needs `confirm_updates`.
- Seed-product conflicts, an invalid currency and malformed input are each rejected per record. Valid records in the same feed still apply.
- **Partial failure:** the failed product stays draft and hidden, and re-running the file recovers it without `confirm_updates`.
- **Concurrency:** two concurrent applies of one source give one `completed` and one `import_in_progress`, with no duplicates.
- Unit tests (38 new, agent-reported count) cover duplicate external IDs, missing fields, invalid variants and the CSV edge cases.
- A run report records source, start and completion times, counts (created, updated, unchanged, skipped, invalid, failed) and per-record reasons. A partially failed run is reported as such.
- **CLI runs (agent-reported):** first apply `create 2, applied 2`; repeat `unchanged 2, applied 0`.

## F. Checkout hardening results
Design: [checkout-hardening.md](../../../architecture/checkout-hardening.md). Report: [AG-003-04-report.md](AG-003-04-report.md).
- **AG6-03 cart binding.** PR [#32](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/32), merged as `c0ccbb9`, with the S3-05 fix in [#34](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/34), merged as `b7d919b`.
  - A SHA-256 over the canonical, server-read cart (sorted lines, variant IDs, quantities, email, names, both addresses, shipping method, totals in cents) is stored in `order_access.binding_hash` together with `bound_session_id`. Client metadata is never used.
  - The binding is checked in the webhook guard and in the `completeCartWorkflow` validate hook. A mismatch flags `needs_attention` and emits `ac.payment.unreconciled` once.
  - Tests cover edits that keep the total the same: email, address and a line swap at the same price.
  - Since #34, start hashes the exact read that `validateCart` checked. A cart changed during start gets `400 invalid_cart`.
  - CEO-verified code and an independent code review; Isolated via integration; the normal payment path is end to end.
- **AG6-04 session reuse.** Before reuse, the session is retrieved from Stripe. Reuse requires that it is open, `livemode=false`, has matching metadata, session, order_ref and amount, has more than 5 minutes to expiry, and still has a matching binding. Otherwise the route answers 409 or creates a new session. (CEO-verified code; Isolated, 4 integration tests.)
- **AG6-07 delayed webhooks.** These cover early return while pending, delayed and repeated delivery, the poller, reconciliation, order creation, final paid, and timeout and failure states. Real Stripe TEST E2E includes the early-return test (E2E run [45972375497](https://github.com/nicklasdiener009-debug/autocommerce-ai/actions/runs/45972375497) on `b8e1f52`). End to end and Isolated; CEO read the runs.
- **Preserved.** Signature verification, atomic event claiming, duplicate-order prevention, backend prices, guest order access, the completion restrictions, the live-key guard and the security headers. All existing integration tests and the E2E suite stayed green on every merged head (CEO read the check runs).

## G. Redis rate-limiting results
PR [#28](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/28) (merged `ba2de6f`) and the S3-03 fix in #34.
- **Limiter.** `src/lib/rate-limit/` is a shared Redis fixed-window limiter: an atomic Lua `INCR` + `PEXPIRE`, hashed keys with no customer data, and counters that expire with the window.
- **Coverage.** It protects checkout start (per cart and per IP), failed order-status lookups (per IP and per order_ref) and the admin import routes. Limits are configurable through env, and a limit answers `429 { code: "rate_limited" }`.
- **Failure behaviour.** If Redis is down, checkout start fails open so customers can pay, while lookups and import fail closed. (CEO-verified code.)
- **Multiple instances.** A two-process test in `backend-integration` shows the limits hold across two backends (CI run on `8831ab0`, CEO read; Isolated).
- **Normal use.** Normal checkout is unaffected: E2E is green on every later head.
- **Proxy headers.** `TRUSTED_PROXY_HOPS` decides how many hops are trusted (0 by default; 1 behind Caddy). Since #34 the storefront forwards exactly one validated client IP to `/store/ac/*` and drops any value the caller sent. The staging env example sets 1 hop (#35). Security re-check: not spoofable through Caddy. Two items still need real staging:
  - step 6a has to show that Next does not append Caddy's IP (R-024 note);
  - IPv6 should be keyed on /64 before any public mode (R-028).

## H. Email implementation and provider
Design: [order-notifications.md](../../../architecture/order-notifications.md). Report: [AG-003-03-report.md](AG-003-03-report.md). PRs [#30](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/30) (merged `cc8ec51`) and [#37](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/37) (merged `0164f97`).
- **Provider choice (C1).** Mailpit as a local catcher for dev and staging (no account). The later recommendation is Brevo free (EU), with Mailjet, Resend and Scaleway TEM as alternatives. The library is nodemailer through the Medusa Notification Module provider `ac-email`. The owner chose Mailpit for staging (D-025). A real provider needs a new owner decision.
- **Events.**
  - The paid-order confirmation comes from `order.placed`, and the dispatcher re-checks that the payment is captured. Reaching the success URL alone sends nothing (integration test).
  - An unreconciled-payment alert goes to operations with IDs only, from the subscriber and a 5-minute detection job.
  - A payment-failure email is deliberately not sent (C2-02, CEO decision): no order exists, and emailing an abandoned checkout needs a consent and legal review.
- **Templates.** NL and DE templates show the order reference, items, quantities, prices in EUR, status, a "support contact to be added" placeholder and a staging/test banner. No legal company details are invented. (CI-verified unit tests.)
- **Reliability.**
  - Dispatch rows are keyed by (subject, template), leased and retried with backoff.
  - Since #37 there is one Medusa idempotency key per attempt, and a row is marked sent only after a success record (AG7-01). Writes are lease-conditional.
  - An email failure never changes the order (outage test).
  - Detection reads oldest first, remembers checked sessions, and keeps a capture due until its alert is recorded (AG7-03, AG7-12).
  - CEO-verified code and CI; Isolated.
- **Security (C5).**
  - No customer data in URLs and no secrets in the frontend. Logs carry IDs and codes only.
  - The data sent to the provider is listed in the design doc.
  - Startup refuses a non-catcher SMTP host without TLS, with TLS 1.2 as the minimum (S3-07).
  - No GDPR compliance is claimed.
  - Guest emails persist in Medusa's notification table (R-026, Awaiting owner).

## I. Oracle Ampere deployment results
**Blocked.** The owner chose "Not now" for the VM (D-024, 14:37). No Oracle Ampere run happened, and **R-014 stays open**.
- **Ready:** run C in [staging-runbook.md](../../../operations/staging-runbook.md) section 12, with steps 1 to 7 including the forwarded-IP check 6a (#36).
- **Cloud substitute (amd64, not Arm, not a substitute for R-014; Isolated, agent-reported):**
  - all 7 services healthy in 43 s;
  - the seed is idempotent (second run `created={}`);
  - 7 products published for Nederland;
  - only `127.0.0.1` ports are published;
  - the storefront has no internet access;
  - a live key is refused;
  - the backend recovered from `kill -9`;
  - the restore drill gave `products=8` matching the live data.

## J. Staging security and access controls
Design: [staging-deployment-design.md](../../../operations/staging-deployment-design.md), [docker-compose.staging.yml](../../../../docker-compose.staging.yml). PRs [#29](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/29), [#33](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/33), [#35](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/35), [#36](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/36).
- **Access.** Fully private (D-025). Caddy listens on `127.0.0.1` only (8000 storefront, 9000 backend and admin, 8025 Mailpit) and is reached by SSH tunnel. Postgres and Redis publish no ports.
- **Networks.** Internal `data`, `app` and `mail` networks.
- **Containers.** Redis uses `requirepass` from a compose secret. Containers run as non-root with pinned images, health checks, restart policies and resource limits.
- **Stripe.** A Stripe CLI forwarder sends test webhooks without opening any port.
- **Admin.** Accounts are created through Medusa's invite flow; passwords are never passed as arguments.
- **Evidence.** CEO read the compose file and Caddyfile; security review AG-003-05 re-checked the fixes. Not observed on a VM (Blocked).

## K. Backup and restoration results
- **Design.** `pg_dump` with its own exit status, size and table floors, then restic to an off-site bucket and an OnFailure marker. The VM cannot delete; prune runs only from the owner's Mac with `--max-unused unlimited`. The restore drill fails when the restic dump fails or is empty (#33, #35).
- **Target.** The owner chose Backblaze B2 free 10 GB instead of R2 (D-026). PR [#38](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/38) (merged `f773c6a`) switched the design to the B2 S3 endpoint, 30-day Object Lock governance retention and a VM key without bypassGovernance. A narrow `.gitleaksignore` lists only two placeholder fingerprints from one commit, so the secrets check is not weakened for anything else (CEO-verified). Whether B2 needs a card and offers free Object Lock is GUESS (R-027).
- **Result.** The restore drill passed in the cloud container (`products=8`, Isolated, agent-reported). **No real off-site backup or restore was run (Blocked).**

## L. Automated test results
CEO-verified by reading the GitHub check runs on each merged PR head and on `main`:
- **Every merged PR** had all checks green on its exact head: `docs`, `secrets`, `workflow-lint`, `tooling-tests` and, where triggered, `stack`, `backend-integration`, `stripe-gate` and `e2e`.
- **`main` after #34 (`b7d919b`, which includes #31):** CI run 120, Stack CI run 71 and E2E run 37 ([run](https://github.com/nicklasdiener009-debug/autocommerce-ai/actions/runs/46012710190)), all success.
- **Agent-reported local counts at the last reported heads:**
  - backend unit 148 (#34) plus catalogue 122+ and notifications 33;
  - HTTP integration 61/61 across all suites (#37);
  - storefront vitest 87/87;
  - `pnpm check` 199/199.
- **Flaky or unexplained:** one E2E failure on the #31 head `0cd7dd7` ("cancel on Stripe keeps the cart") in a PR with no storefront change. It passed on the next two heads. The cause is unknown because the trace was unreadable from the sandbox, so it is not called a flake (R-025).
- **Coverage:** since #39, CI prints coverage on every run. The integration run covers 78.2% of lines in all of `src` (see M).

## M. Independent review findings
Security review AG-003-05 and code review AG-003-06 were read-only threads separate from the builders. Both are copied as [security-review.md](security-review.md) and [AG-003-06-code-review.md](AG-003-06-code-review.md). (Agent-reported; the CEO read every fix diff.)

| Severity | Security (S3-xx) | Code, architecture and QA (AG7-xx) |
|---|---|---|
| Critical / High | none | none |
| Medium | S3-01, S3-02, S3-04 fixed (#33); S3-03 fixed (#34, #35) | AG7-02, AG7-04 fixed (#31); AG7-01, AG7-03 fixed (#37); AG7-16 fixed (#39), with a coverage gap to target recorded as R-032 |
| Low | S3-05 fixed (#34); S3-06 fixed with residual R-031 (#37); S3-07 fixed (#37); S3-08 fixed (#33); S3-09 accepted (egress needed for Stripe, documented) | AG7-06, AG7-07 fixed; AG7-12 fixed before merge (#37); AG7-19..21 fixed (docs); AG7-05, AG7-08, AG7-13..15, AG7-17 recorded for PROMPT-004 |
| Info | S3-10..14 recorded | AG7-09, AG7-10 recorded |

AG7-16 (medium, QA): no coverage was measured anywhere. This is fixed in PR [#39](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/39) (merged `981adf5`), using Jest's built-in coverage with no new dependency and no thresholds yet. The measured baseline for the HTTP integration run is as follows, in lines/branches % (agent-reported numbers from CI on `0d53abf`; CEO read the diff and the green checks):
- stripe-checkout: 74.5/57.3
- order-access: 81.0/70.4
- start route: 94.6/83.1
- status route: 93.5/71.0
- notifications: 79.3/57.3
- all of `src`: 78.2/58.5

None of these meets the strategy's 95% target for money and order code, and the gaps are mostly error and fallback branches (R-032, a PROMPT-004 prerequisite). The stale [testing-strategy.md](../../../engineering/testing-strategy.md) was updated in the same PR (AG7-18).

The architecture review found the PROMPT-003 code inside ADR-0001/0002: a modular monolith, standard Medusa workflows, no parallel product database, and no new technology beyond the `ioredis` and `nodemailer` libraries.

## N. Defects discovered and revisions made
- **Found by review before or after merge:** S3-01..08 and AG7-01..07, AG7-12 (fixed, see M).
- **AG7-12:** a lost alert when the enqueue was busy. Found during the re-check of #37 and fixed before merge.
- **S3-05:** the binding race at checkout start. Fixed in #34 with a race test that fails on the old code.
- **AG7-02:** published before NL content and stock existed. Fixed so publishing comes last.
- **Process:** the four workstream threads stopped three times on platform usage limits (00:22 to 04:02, 04:22 to 09:01, 09:31 to 14:02) and were woken again by the CEO. No work was lost.
- **Revisions requested by the CEO:** per-source apply lock, auth tests and a fresh re-plan on apply (#31); TRUSTED_PROXY_HOPS in staging (#35); the step 6a smoke check (#36); the B2 switch (#38) and coverage measurement (#39).

## O. Agent activity and responsibilities
| Agent | Thread | Scope | PRs |
|---|---|---|---|
| CEO | PROMPT-003 CEO thread | Audit, contracts, briefs, reviews, merges, checklist, report | docs on `claude/project-thread-map17n` |
| AG-003-01 DevOps | staging thread | Staging compose, Caddy, backups, runbook | #29, #33, #35, #36, #38 |
| AG-003-02 Backend catalogue | catalogue thread | Import module, admin API, CLI | #31 |
| AG-003-03 Email | email thread | Notification module, templates, detection job | #30, #37 |
| AG-003-04 Payments / backend | payments thread | Rate limits, binding, reuse, delayed webhooks | #28, #32, #34, #39 |
| AG-003-05 Security (read-only) | security review thread | Independent security review and re-checks | none |
| AG-003-06 Code review (read-only) | code review thread | Code, architecture and QA review | none |

Briefs: [AG-003-01](AG-003-01-brief.md), [AG-003-02](AG-003-02-brief.md), [AG-003-03](AG-003-03-brief.md), [AG-003-04](AG-003-04-brief.md), [AG-003-05](AG-003-05-brief.md), [AG-003-06](AG-003-06-brief.md). Every builder delivered a 14-item completion report in this folder. No two agents owned the same files. The frontend and QA roles were not staffed separately: the storefront change was limited to the client-IP helper (#34), and QA was covered by CI, the reviews and the architecture and QA review.

## P. Checklist reconciliation
The checklist has 71 rows. Final state: 35 VERIFIED, 28 COMPLETED, 7 BLOCKED, 1 NOT APPLICABLE, and none NOT STARTED, IN PROGRESS or AWAITING OWNER (CEO-reconciled 15:05).
- **BLOCKED:** A1-01, A2-01, A4-01..04, because there is no VM (D-024). A5-02 (the real off-site drill) is blocked for the same reason.
- **NOT APPLICABLE:** C2-02 (CEO decision, section H).
- **Merge log (G-03):** #29 `b4f6a9a`, #28 `ba2de6f`, #30 `cc8ec51`, #32 `c0ccbb9`, #33 `6b7998f`, #31 `6e77138`, #35 `12cca10`, #34 `b7d919b`, #36 `f69c94d`, #37 `0164f97`, #38 `f773c6a`, #39 `981adf5`. Each had green CI on its exact head, a review and CEO acceptance, and used a merge commit, and each was reported to the owner in the CEO thread.
- **UPDATE STATUS** (the reconcile_requests collection) is kept unchanged from PROMPT-002. No scheduled poller was added.

## Q. Token and computational resource usage
Per-agent token figures: **n/a (not reported)**. The project-thread platform does not expose token counts to the CEO, and none are invented (D-023).
- **Qualitative only (GUESS by the CEO):** the heaviest workstreams were payments (D: three PRs with deep integration tests) and email (C: two PRs plus a re-review cycle).
- That consumption produced the main verified safety gains: binding, the multi-instance limits and the AG7-01/AG7-12 fixes.
- The reviews were run read-only, on findings, without re-running tests, to save compute.
- The three usage-limit stops cost wall-clock time, not results.

## R. Outstanding risks and owner decisions
Register: [risks.md](../../registers/risks.md). Decisions: [decisions.md](../../registers/decisions.md) D-024..D-027.
- **Owner decisions still open:**
  - an Oracle VM when wanted (D-024), which unblocks run C and R-014;
  - a guest email retention period (R-026);
  - a real email provider (Brevo recommended) before any real sending;
  - a native-speaker NL/DE review;
  - legal, tax, shipping and privacy (unchanged from PROMPT-002).
- **Open technical risks:**
  - R-014: Ampere not run.
  - R-025: unexplained E2E failure.
  - R-027: B2 card and Object Lock are GUESS.
  - R-028: IPv6 /64 keys.
  - R-030: remote images not shown.
  - R-031: the detection backlog under a flood.
  - R-032: coverage is below target.
  - R-023: `ajv` moderate advisory.
  - Not done in this prompt: AG7-13..15 module boundaries and AG7-17 property tests.

## S. Final readiness assessment
**READY WITH DISCLOSED EXCEPTIONS.**
- **Catalogue, checkout and email acceptance criteria are met** on `main` (CEO-verified code and CI). Catalogue and checkout are end to end through E2E. Email delivery is Isolated, because no SMTP server outside CI was available and Mailpit on a VM is blocked.
- **Staging criteria are not met: Blocked by owner decision D-024.** Services, health, migrations, Redis, backup and restore, and the TEST Stripe flow were shown only in an amd64 cloud container (Isolated, agent-reported). **Nothing is deployed, and staging is not production-ready.**
- **Security:** no unresolved critical or high findings. All medium security findings are fixed. The medium QA finding AG7-16 is fixed: coverage is now measured. The gap to the 95% target is disclosed as R-032.
- **Compliance:** no live Stripe keys (CEO-verified: `git grep` finds `sk_live_` only in guard tests and docs), no production deployment and no real customer operations. No legal or GDPR compliance is claimed.

## T. Recommended PROMPT-004
Recommended title: **PROMPT-004: Supplier Integration and Product Data Pipeline**, with two prerequisites folded in first.
1. **Prerequisites (small):**
   - If the owner says yes to a VM: run C on Oracle A1 to close R-014, plus the first B2 backup and restore.
   - Raise money and order coverage to the 95% target, then enforce thresholds (R-032).
   - Module-boundary cleanup AG7-13..15, so supplier code builds on clean seams.
2. **Supplier pipeline:**
   - Supplier feeds as named import sources on the PROMPT-003 import (ownership key `source:external_id` is already in place).
   - A normalisation layer, and scheduled stock and price sync through the same planner with its confirmation rules.
   - Supplier reliability tracking and per-source data-quality reports, built on the existing run reports.
3. **Foundation for AI product research:**
   - product source tracking;
   - quality scores, read-only for now.
   - AI spend stays at $0 until revenue (owner standing rule).

The CEO recommends PROMPT-004 and has **not** started it.

## Change log
- 2026-11-27 PROMPT-003 CEO: created.
