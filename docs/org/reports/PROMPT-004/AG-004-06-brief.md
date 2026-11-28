# Agent brief: AG-004-06 (Orchestration, reliability, data quality and admin)

Status: authoritative
Owner: CEO

Prompt: PROMPT-004 Parts 8, 9, 10 · Model: deeper reasoning for run status, locks and recovery · Permission: C1 in a thread · Rules: [AG-004-00](AG-004-00-common-rules.md)

## Objective
The orchestrator that runs connectors through the domain services, with locks, checkpoints, retries, scheduling and backoff; reliability metrics from real events; deterministic quality scoring; the admin API and CLI; and the end-to-end integration test. Contract sections 11-13. Checklist rows O-01..O-12, Q-R01..Q-R08, A-01..A-08, E-01.

## Task
1. Module `supplier_sync` (`src/modules/supplier-sync/`): `supplier_sync_run`, `supplier_sync_checkpoint`, `supplier_sync_event`, `product_quality_score`. Migration; register in `medusa-config.ts`.
2. `src/lib/supplier/orchestrator/`: `runSync(container, {supplier_id, kind, trigger, upload?, confirm_updates?})` → `SyncRunReport`; status rules of section 11 (never `succeeded` after a fetch error); locks `supplier-sync:<supplier>:<domain>` (Locking Module, lease renewal per page, contention → `sync_in_progress`); checkpoints per page; recovery; abandoned-run cleanup; capability checks; supplier status rules (paused/configured/disabled).
3. Scheduler job `src/jobs/supplier-sync-scheduler.ts` (every 5 minutes) with per-supplier schedules, backoff, `failing` transitions, at most 2 starts per tick.
4. Reliability metrics from `supplier_sync_event` and runs (section 12), `null` when no data.
5. Quality scoring `src/lib/supplier/quality/` (pure, versioned rules, components stored), read-only, and the research export.
6. Admin routes `src/api/admin/ac/suppliers/**` (section 13) with the shared rate limiter, strict body schemas, no secret values in any response; CLI `src/scripts/supplier-sync.ts` + `supplier:sync` script.
7. End-to-end integration test `integration-tests/http/supplier-pipeline.spec.ts` with the AG-004-03 test server: supplier input → connector → canonical → validation → normalisation → mapping → Medusa catalogue → stock/cost update → run report, plus repeated run no-op, out-of-order, concurrent runs, interruption and recovery, pause and reactivation, 401 without auth and with a publishable key, nothing under `/store`. Until upstream PRs merge, build with fakes of `CatalogueSync`, `StockSync`, `CostSync` and the connector interfaces; wire the real ones as they land.

## Allowed paths
`apps/backend/src/modules/supplier-sync/**`, `apps/backend/src/lib/supplier/orchestrator/**`, `apps/backend/src/lib/supplier/quality/**`, `apps/backend/src/jobs/supplier-*.ts`, `apps/backend/src/api/admin/ac/suppliers/**`, `apps/backend/src/api/middlewares.ts` (your route entries only), `apps/backend/src/scripts/supplier-sync.ts`, `apps/backend/integration-tests/http/supplier-pipeline.spec.ts`, `apps/backend/integration-tests/http/supplier-admin.spec.ts`, one entry in `medusa-config.ts`, `package.json` script.
