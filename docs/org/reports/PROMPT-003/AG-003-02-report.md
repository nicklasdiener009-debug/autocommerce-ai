# Completion report — AG-003-02

Status: authoritative
Owner: CEO

1. Assignment: PROMPT-003 workstream B, catalogue ingestion (checklist P1-01, B1-01..B8-01), brief `docs/org/reports/PROMPT-003/AG-003-02-brief.md` (CEO branch, commit 3e50131), plus the CEO review additions of 2026-11-27 (per-source apply lock, auth tests, fresh re-plan on apply).
2. Work completed:
   - Contract [catalogue-import.md](../../../architecture/catalogue-import.md) v1.1: canonical JSON and CSV schema, mapping to Medusa, ownership key, protected fields, confirmation rules, report, safety, tests. CEO approved v1 and the three additions are folded in.
   - Module `catalogue_import` (`apps/backend/src/modules/catalogue-import/`): dependency-free RFC 4180 CSV reader and formula-neutralising writer; parser for CSV and JSON into one canonical shape; strict zod validation with per-record errors and feed-wide duplicate checks; image host allow-list (no downloads); pure planner (`create`, `unchanged`, `update_minor`, `update`, `conflict`, `invalid`); apply through standard Medusa workflows; idempotent stock and translation sync; per-source lock via the Medusa Locking Module (Redis provider); run reports stored in table `catalogue_import_run`.
   - Entry points: CLI `pnpm --filter @autocommerce/backend catalogue:import <file> [apply] [confirm-updates] [publish] [report-out=<path>]`; admin API `POST /admin/ac/catalogue-import`, `GET /admin/ac/catalogue-import/runs`, `GET /admin/ac/catalogue-import/runs/:id[?format=csv]`. No `/store` route.
   - Synthetic sample feeds (JSON and CSV) using the storefront's `/demo/*.svg` placeholders.
3. Files created: `docs/architecture/catalogue-import.md`, `apps/backend/src/modules/catalogue-import/{index,service}.ts`, `.../models/catalogue-import-run.ts`, `.../migrations/Migration20261127041106.ts` and snapshot, `.../lib/{schema,csv,parse,validate,plan,state,apply,run,report}.ts`, `.../__tests__/import.unit.spec.ts`, `apps/backend/src/api/admin/ac/catalogue-import/{shared,route}.ts`, `.../runs/route.ts`, `.../runs/[id]/route.ts`, `apps/backend/src/scripts/catalogue-import.ts`, `apps/backend/src/scripts/catalogue-samples/{demo-supplier.json,demo-supplier.csv,README.md}`, `apps/backend/integration-tests/http/catalogue-import.spec.ts`, this report.
4. Files modified: `apps/backend/medusa-config.ts` (register module), `apps/backend/src/api/middlewares.ts` (6 MB body limit and rate-limit hook on the admin import routes; outside the brief's listed paths but the only place Medusa reads route middleware), `apps/backend/package.json` (script `catalogue:import`; outside the listed paths, needed for the CLI entry). No new dependency.
5. Important decisions:
   - Ownership: `product.external_id = "<source>:<external_id>"`; an import touches only products it owns. Seed and admin products are read-only (`handle_taken` / `sku_taken` conflicts).
   - Preview is the default; apply needs `apply`; significant updates need `confirm_updates`; publishing needs `publish`; nothing is ever deleted (absent variants reported `not_in_feed`).
   - Medusa's built-in product CSV import was not used: no per-locale content, ownership, allow-list, stock or publish guard. Its building blocks (core workflows) are used.
   - v1 does not change product options (conflict `options_changed`) and does not touch variants with prices in other currencies or with rules (`protected_prices`).
   - A missing translation row is a minor repair, so re-running a file after a partial failure needs no `confirm_updates`.
   - `medusa exec` rejects `--flags` and drops arguments after `--`, so CLI options are plain words (verified locally).
   - Rate limiting: the shared AG-003-04 limiter (`rateLimit`, name `catalogue_import_ip`, per client IP, fail closed, `CATALOGUE_IMPORT_RATE_LIMIT` default 30 per window) on all admin import routes, wired after #28 merged.
6. Tests performed (exact commands), Node 26.13.1, pnpm 10.28.0, local Postgres 16 (apt) and Redis 7 in the cloud sandbox:
   - `pnpm check` (repo root)
   - `pnpm --dir apps/backend test:unit`
   - `DB_HOST=127.0.0.1 DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://127.0.0.1:6379 pnpm --dir apps/backend test:integration:http`
   - `python3 scripts/check_docs.py`, `python3 -m unittest discover -s scripts/tests -v`
   - Manual CLI runs against a seeded local DB: JSON preview, JSON apply with publish, repeated apply, CSV apply, CSV apply with publish.
7. Test results:
   - `pnpm check`: exit 0 (format, lint, typecheck, test, build). Lint 0 warnings after the final fix.
   - Unit: `Test Suites: 9 passed, 9 total`, `Tests: 122 passed, 122 total` (38 new in `import.unit.spec.ts`).
   - Integration: `Test Suites: 2 passed, 2 total`, `Tests: 38 passed, 38 total` (29 existing checkout tests unchanged, 9 new import tests: 401 without auth and with a store key, no store route, client plan rejected, preview writes nothing, first apply and store visibility in NL/DE, repeated apply no-op, stock-only vs confirmed price/content update, seed product conflict and invalid currency, malformed input, partial failure and recovery by re-run, concurrent applies of one source give one `completed` and one `import_in_progress` with no duplicates, seed catalogue still visible).
   - Docs check exit 0; scripts unittest `Ran 58 tests ... OK`.
   - Manual CLI: first apply `create 2, applied 2`; repeat `unchanged 2, applied 0`; CSV `create 2`; CSV with publish on existing drafts `update 1, needs confirmation 1`.
   - CI on the PR: see the PR checks; not claimed here until the run is read.
8. Known defects: none known.
9. Remaining work:
   - Storefront shows only `/demo/*.svg` images, so allow-listed remote images are stored but not displayed (CEO-recorded follow-up for `apps/storefront/lib/catalogue.ts`).
   - Contract table in `first-shopping-journey.md` section 9 ("Anything else custom needs a CEO change") should list the catalogue-import module and admin routes; that file is the CEO's.
   - v2 candidates: option changes, admin UI widget for upload/preview.
10. Risks: a large feed applies product by product (about 50 to 100 ms each locally), so 1,000 products take minutes inside one admin request; the CLI suits large feeds better. The lock expires after 900 s; an apply running longer could overlap a second one (GUESS: far above current feed sizes).
11. Dependencies: Medusa Locking Module with the Redis provider (configured when `REDIS_URL` is set; without Redis the in-memory provider only protects one process). Seeded sales channel, shipping profile and stock location (or `CATALOGUE_IMPORT_*` names).
12. Confidence and limitations: high for the tested paths. Tests ran on Postgres 16, not the staging Postgres 17 (CI uses its own service versions). Payments, checkout and storefront code were not changed.
13. Recommended next steps: CEO review and merge; then add the limiter, the storefront image allow-list, and an admin UI for upload and preview.
14. Git branch and commit reference: branch `claude/project-thread-uf4wy0`; commits and PR listed in the CEO thread report.

Tokens: n/a (not reported).

## Change log
- 2026-11-27 AG-003-02: created.
- 2026-11-27 AG-003-02: after merging main with #28: shared rate limiter wired, 429 test, `CATALOGUE_*` in `apps/backend/.env.example` (CEO request). Re-run: `pnpm check` exit 0, unit 133/133, HTTP integration 41/41 (3 suites, 10 import tests).
- 2026-11-27 AG-003-02: code review AG-003-06 fixes: AG7-02 (draft until stock and translations are written, publish last, `pending_publish` repair), AG7-04 (missing status keeps the current one), AG7-06 (lock lease 300 s renewed per product; `lock_unavailable` and `lock_lost`). Tests: partial-failure test asserts the failed product stays draft and hidden; new AG7-04 integration test; unit tests for status, repair and lock errors.
