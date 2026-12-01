# Completion report — AG-004-02

Status: authoritative
Owner: CEO

1. **Assignment:** PROMPT-004 Part 2 carried-in quality items ([brief](AG-004-02-brief.md)): R-032 money and order coverage, AG7-17 property tests for existing money code, coverage thresholds, R-023 `ajv`, R-025 E2E history, R-031 doc check.
2. **Work completed:**
   - Re-measured unit coverage on `main` 7d00fe4 (same numbers as the [initial audit](initial-state-audit.md)), listed every uncovered branch per file from Jest's JSON report, and wrote behaviour tests for them. Unit tests 385 → 546, suites 19 → 29.
   - Notifications: Medusa wiring (`container.ts`: only a stripe-checkout capture counts as paid, invalid recipients never sent, operator alert skips reconciled payments, non-`success` Notification records count as not sent), the dispatch store (`service.ts`: duplicate and racing inserts, error propagation, SQL parameter order, lease-holder result), dispatch failure paths (store down, prepare failure, skip, permanent failure, lease lost on every outcome, markSent failure gives a documented second copy), detection paths (Medusa-recorded captures, carts with orders or none, Stripe unavailable or unconfigured, binding mismatches on metadata, amount, livemode and currency, expired and open sessions, page cap), SMTP outcomes (rejected recipient = permanent `smtp_5xx`, no provider message leaked, option validation).
   - Order creation failure: the complete-cart binding hook (blocks the order, flags attention, emits once, still blocks with no event bus, skips a retry after the order exists, picks the authorized session).
   - Subscribers and jobs: payload guards, event names and schedules, the detection job logs a code only and never throws.
   - Edge inputs on start and status routes, session reuse, webhook mapping without metadata, guest order access with malformed refs and missing hashes, the AG7-13 re-export shims.
   - Property tests (`fast-check` 4.10.2): `toCents`/`fromCents`, cart binding hash, catalogue price validation and `normAmount`.
   - Unit coverage thresholds per critical folder in `apps/backend/jest.config.js`; table, exclusions and reasons in [testing-strategy.md](../../../engineering/testing-strategy.md#coverage-thresholds-r-032-prompt-004). A deliberately raised threshold was checked to fail the run.
   - R-023: pnpm override `@rushstack/node-core-library>ajv` → 8.20.0 (same major, patched ≥ 8.18.0). `pnpm audit`: no known vulnerabilities.
3. **Files created:** `apps/backend/src/__tests__/{complete-cart-binding,subscribers-jobs,cart-binding.property}.unit.spec.ts`, `apps/backend/src/api/__tests__/money-order-edges.unit.spec.ts`, `apps/backend/src/modules/notifications/__tests__/{container,service,detection-paths,provider-smtp}.unit.spec.ts`, `apps/backend/src/modules/stripe-checkout/__tests__/money.property.unit.spec.ts`, `apps/backend/src/modules/catalogue-import/__tests__/amount.property.unit.spec.ts`, this report.
4. **Files modified:** `apps/backend/jest.config.js` (thresholds, unit run only), `apps/backend/src/modules/notifications/__tests__/dispatch.unit.spec.ts`, `apps/backend/src/api/__tests__/{start,status}-route.unit.spec.ts`, `package.json` (`pnpm.overrides`), `pnpm-lock.yaml`, `docs/engineering/testing-strategy.md`. No production code changed.
5. **Important decisions:** thresholds are the measured value rounded down (several are 100); they apply to the unit run, where the error branches are proven, not to the HTTP integration run. Test files for subscribers, jobs and the workflow hook live in `src/__tests__/` so Medusa's loaders never see them in `src/subscribers`, `src/jobs` or `src/workflows`.
6. **Tests performed:** `python3 scripts/check_docs.py`; `python3 -m unittest discover -s scripts/tests -v`; `pnpm check` (format, lint, typecheck, unit tests with coverage, build); `pnpm --filter @autocommerce/backend test:integration:http` with local Postgres 16 and Redis 7; `pnpm audit`.
7. **Test results:** check_docs exit 0; scripts tests 58 OK; `pnpm check` exit 0 (unit: 29 suites, 546 tests passed, thresholds met; lint 0 errors, 4 existing warnings); HTTP integration 4 suites, 61 tests passed (run after the `ajv` override, so Medusa's migrations still run); `pnpm audit`: "No known vulnerabilities found".
   Unit coverage, lines / branches %: stripe-checkout 98.8 / 99.1, order-access 100 / 96.3, lib/checkout 100 / 100, api/store/ac 100 / 99.5, notifications 99.3 / 95.5, workflows/hooks 100 / 100, subscribers 100 / 100, jobs 100 / 100. All of `src`: 74.4 / 73.6 (catalogue import and rate limiting are outside this brief). HTTP integration numbers are unchanged from the audit (no integration tests added).
8. **Known defects:** none found in production code. Observations, no change made: (a) a `markSent` database error after a successful send is recorded as `send_failed` and retried, so the guest can get a second copy; this is the documented at-least-once guarantee (order-notifications.md section 4) but the reason code is misleading. (b) The email provider renders the operator template with `undefined` values when called without data; the dispatcher never does that.
9. **Remaining work:** none for the 95 % target. Uncovered branches left on purpose are listed with reasons in testing-strategy.md.
10. **Risks:** 100 % thresholds fail CI on any new untested line in those folders (intended). Postgres 16 locally vs 17 in CI.
11. **Dependencies:** none. Risk register rows are CEO-owned; suggested updates: R-023 mitigated by this PR's override; R-025 not recurred (below); R-031 entry still matches the code (50 lookups per run, 10 × 500 sessions, `detection.truncated`, now asserted by a unit test); R-032 met for unit coverage with thresholds.
12. **Confidence and limitations:** high for the unit evidence. CI on the PR head is the authority; read it before merging. Token figures: n/a (not reported).
13. **Recommended next steps:** if wanted, a reason code `mark_failed` for (a) in a later fix; supplier workstreams add their own thresholds when their folders exist.
14. **Git branch and commit reference:** `claude/project-thread-5haqrb`, PR to `main` (see PR link in the CEO thread).

## R-025 E2E history
GitHub Actions `e2e.yml`: 49 runs. The only failure after PROMPT-002 is run 45971011674 on PR #31 head 0cd7dd7 (2026-11-27 09:07 UTC). All 18 completed runs after it on PR heads and `main` up to 22d2bca (2026-11-28 00:34 UTC), succeeded; four others were cancelled by a newer push. It has not recurred.

## Change log
- 2026-11-29 AG-004-02: report created.
