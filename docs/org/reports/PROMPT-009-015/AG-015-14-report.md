# AG-015-14 SEC-W2 delta residuals (B50)

Base: `claude/prompt-009-015-wave-2c` @ f4ffb2a. Branch: `task/AG-015-14-sec-w2-residuals`.
Source: `reviews/SEC-W2-delta.md` (SEC-W2-01..12). Each finding was checked by grep and by reading the cited code on main @835b0ba, the 2b head @666df1c and the 2c head @f4ffb2a.

| ID | Status | Where / evidence |
|---|---|---|
| SEC-W2-01 | Already fixed (2c) | 6838ade, 99684aa: `workflows/pricing/cost-source.ts` derives cost model, rule set, evidence and `cost_observed_at` from the supplier offer and the store cost profile; `createProposalBody` no longer accepts them; `inputs_hash` binds them for approval; `apply.ts` refuses data older than `PRICING_COST_MAX_AGE_S` (409 `cost_stale`). Not on main until 2c merges. Open (owner/CEO, optional): `max_data_age_s` on `price.apply` in the catalogue. |
| SEC-W2-02 | Already fixed (main) | 9fd557f: signup/confirm routes `user: true`; token only in the mock mail, never returned; `marketing_consent.simulated`, and live reads ignore simulated rows. |
| SEC-W2-03 | Already fixed (main) | 9fd557f: `Migration20261211225703` append-only triggers (update, delete, truncate) on `marketing_consent` and `marketing_campaign_event`. |
| SEC-W2-04 | Already fixed (main) | HMAC under `MARKETING_CONSENT_HASH_KEY` (`lib/marketing-ops/consent.ts`), required outside development and test. |
| SEC-W2-05 | **Fixed here** (round 2 after IR-W2-50) | Completing a deletion first runs `support.eraseRequester`: in the requester's cases in the store (from their intake contacts, plus cases whose `sender_email_hash` matches one of their addresses, i.e. admin manual intake) it redacts inbound and unapproved draft bodies, soft-deleted rows included, and clears `sender_email_hash`. `privacyRequest.erasureTargets` (completion gates) gives the case ids and addresses; `completeRequest` requires the redaction result (400 otherwise, F4) and re-checks the case ids under its lock (409 `erasure_targets_changed`, route retries up to 3 times, F2); a second idempotent pass after completion catches messages that arrived in between. `ERASURE_RETENTION_NOTE` states exactly what is redacted and kept (F1/F3; reject reasons are codes, not text). F5 (contacts erased before this change) skipped, pre-launch. |
| SEC-W2-06 | Already fixed (main/2c) | post-purchase `fcafc9d` and commerce-ceo `50c7a6e` answer 404 `store_not_found`; pricing reads the store registry (`prices.store` → `getStore`, 404) on store-level routes, by-id routes are store-filtered in SQL. |
| SEC-W2-07 | Already fixed (main/2c) | `decideCreative`/`decidePlan` refuse the author (`self_approval_forbidden`); governance `decide_` refuses self-approval (SEC-0915-01). |
| SEC-W2-08 | Accepted risk | No direct effect: execution still passes `authorize` (pause, environment, `live_not_enabled`). Contract 6.3 should state that agent approvals are not actor-bound (CEO doc change). |
| SEC-W2-09 | Covered by B48 | AG-015-08d (IPv6 /64 limiter keys). |
| SEC-W2-10 | Already fixed (2b) | 89fce0a: both sweeps return unless `ORDER_OPS_SCHEDULE=on`. Not yet on 2c/main until 2b merges. |
| SEC-W2-11 | Accepted risk | No live transport. Before any live acknowledgement transport, add a global daily cap next to the per-IP and per-address limits. |
| SEC-W2-12 | Already fixed (main) | 1b28626: `emailHashKey` calls `acEnvironment(env)`. |

## Tests run

- `tsc --noEmit` (backend): pass.
- Module integration: `src/modules/privacy-request/__tests__/*`, `src/modules/support/__tests__/storage.spec.ts`: 3 suites, 43 tests, pass (round 2).
- HTTP integration: `integration-tests/http/support-intake.spec.ts` (deletion asserts intake and manual-intake inbound bodies are `[redacted]` and the sender hash is cleared), `integration-tests/http/security/security-wave2-poc.spec.ts`: 2 suites, 17 tests, pass (round 2).
- Prettier check on changed files: pass.
