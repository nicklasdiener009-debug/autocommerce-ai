# Completion report — AG-004-06

Status: authoritative
Owner: CEO

1. **Assignment:** [AG-004-06 brief](AG-004-06-brief.md): orchestration, scheduler, reliability metrics, quality score, admin API and CLI, end-to-end test (contract sections 11 to 13 of [supplier-pipeline.md](../../../architecture/supplier-pipeline.md)).

2. **Work completed:**
   - Module `supplier_sync` with `supplier_sync_run`, `supplier_sync_checkpoint`, `supplier_sync_event`, `product_quality_score` and its migration, registered at the end of `modules` in `medusa-config.ts`.
   - Orchestrator `executeRun` / `runSync(container, req)`:
     - status rules of section 11: never `succeeded` after a fetch error, a lost lock or an apply failure; a quarantine share at or over `quarantine_fail_ratio` (default 0.2) gives `partial`; empty feeds fail unless `empty_feed_valid`.
     - lock `supplier-sync:<supplier>:<domain>` on the Locking Module, lease 300 s renewed per page; contention gives 409 `sync_in_progress` and no run row; a locking outage gives 503.
     - a checkpoint is stored after each applied page (stock and cost). Catalogue runs and full-snapshot suppliers apply once at the end.
     - incremental runs start from the last successful checkpoint. `recovery` resumes the latest partial or failed run from its stored checkpoint (attempt + 1).
     - capability checks run before any request (`capability_missing`). Supplier status gates apply: paused allows manual `validation_only` only; configured and disabled never run.
     - reliability events come only from what happened. `markStale` runs after every stock or cost run, failed ones too, and never changes levels.
     - registry bookkeeping covers last attempt and success per domain and health. Active becomes `failing` after 3 consecutive failures and `failing` goes back to `active` after a success; an operator's pause is never overridden.
     - abandoned-run cleanup: a `running` row whose lock is free is marked failed with `abandoned`.
   - Scheduler job `src/jobs/supplier-sync-scheduler.ts` (every 5 minutes): per-supplier schedules, backoff ×2 per failure (cap ×16 and 7 days), at most 2 starts per tick, upload feeds and suppliers without the capability skipped, incremental once a checkpoint exists.
   - Metrics from runs and events over a window (default 30 days). Every metric is `null` when the window has no runs.
   - Quality score `src/lib/supplier/quality/` (`QUALITY_RULES_VERSION = q1.2026-11-27`): 11 weighted rules (sum 100) with pass/partial/fail/no_data and a reason. Rules without data are left out and their weight is redistributed (shown as `effective_weight`). Scores are stored per link after each writing run and are read-only.
   - Research export `GET /admin/ac/suppliers/research-export` and the CLI `research-export`: JSON only, no customer data, no AI call.
   - Admin routes `src/api/admin/ac/suppliers/**` for every row of section 13, with the shared `supplier_admin_ip` limiter (fail closed), strict zod bodies, `secrets` as set-flags only, and 6 MB body only on `/sync`.
   - CLI `pnpm --filter @autocommerce/backend supplier:sync <supplier> <kind> [domain=] [file=] [confirm-updates] [report-out=]`.
   - Integration tests `supplier-pipeline.spec.ts` and `supplier-admin.spec.ts`.

3. **Files created:** `apps/backend/src/modules/supplier-sync/**`, `src/lib/supplier/orchestrator/{ports,store,lock,status,run,schedule,metrics}.ts` and `__tests__/`, `src/lib/supplier/quality/{rules,refresh,export,content}.ts` and `__tests__/`, `src/jobs/supplier-sync-scheduler.ts`, `src/api/admin/ac/suppliers/**`, `src/scripts/supplier-sync.ts`, `integration-tests/http/supplier-{pipeline,admin}.spec.ts`, this report.

4. **Files modified (shared, within the rules):** `medusa-config.ts` (one module entry), `package.json` (script `supplier:sync`), `.env.example` (`# SUPPLIER_ADMIN_RATE_LIMIT=`), `src/api/middlewares.ts` (three supplier route entries only).

5. **Important decisions (for CEO review):**
   - **Ports, not imports.** E reaches B/C/D only through `SupplierPipelinePorts` (`orchestrator/ports.ts`), resolved from the container key `supplierPipelinePorts`. Until it is registered every call fails with `pipeline_not_wired` (admin answers 503; the scheduler does nothing). **Wiring the real implementations is a follow-up slice** once AG-004-03/04/05 merge: one loader or module registration that builds the ports from their services. Port method names are a proposal for B/C/D (`LinkPort`, `OfferPort`, `SupplierRegistryPort`); adapters can bridge any naming difference.
   - Outcomes `not_linked` and `pending_review` count as `unchanged` (with codes in `error_summary`). `rejected` counts as quarantined, `stale_update` as `stale`.
   - Catalogue runs collect all pages and call `CatalogueSync.applyProducts` once, so duplicates across pages are detected and there is one `catalogue_import_run_id`. Their checkpoint is stored after that apply.
   - A run that cannot start records nothing: unknown or non-runnable supplier, a bad request or a lock that is held.
   - Validation-only runs do not touch registry attempt times, health or status.
   - Run rows hold at most 500 quarantine records; `counts.quarantined` has the total.
   - (CEO D3, 2026-12-01) Stock/cost results without an input observation (`absent_from_snapshot`, `cost_missing`, or any result whose variant was not in the batch) are counted in the run's `derived_results` by code, never in `counts` or `error_summary` (migration `Migration20261201004128`).

   - Review fixes (AG-004-08 review of #48, security review AG-004-07), 2026-12-01:
     - AG8-23 / M2: a lease heartbeat every 60 s for the whole run, a lease check before every apply, and the run budget timer kept through the final apply. A lost lease ends the run with `lock_lost`; a run row that is no longer `running` (for example marked `abandoned`) is never overwritten.
     - AG8-24: `feed_generated_at` and `run_started_at` are passed to `StockSync` and `CostSync`.
     - AG8-25 / L2: price-alert and match-candidate decisions need `actor_type` `user` (403 `forbidden` for secret API keys) and pass the actor id to the port.
     - AG8-26: `not_linked` counts as unusable (it no longer counts as unchanged); derived results are never counted as applied.
     - AG8-30: mapped records still marked `raw_unnormalised` are rejected with `pipeline_not_wired`.
     - M1: the per-run connector context comes from `ports.connectorContext` when wired (its own rate limiter and the run's AbortSignal).
     - L3: `POST /:id/sync` answers 202 with the run id and the report path, and the run continues in the background. Start errors (409, 503, gates) still answer at once.
     - L5: a checkpoint cursor that is a URL with a query string is never stored.
     - Wiring notes: `secretStatus` is awaited.
     - Security re-review: `connectorContext` is a required port with no shared fallback (the ports no longer carry a shared `http` or `resolveSecret`); unwired, runs fail and validation answers 503 with `pipeline_not_wired`. `sendError` maps only `SyncError` codes to 4xx (`*_not_found` 404, `invalid_*` 400, else 409); a `ConnectorError` (for example a supplier's 401/403) answers 502 `supplier_upstream_error`, and a status carried by any other error is ignored.
     - AG8-35: match-candidate decisions pass `{ actor_id }`.

6. **Tests performed:**

   ```
   python3 scripts/check_docs.py
   python3 -m unittest discover -s scripts/tests -v
   pnpm check
   pnpm --filter @autocommerce/backend test:integration:http   (DB_HOST=127.0.0.1 … REDIS_URL=redis://127.0.0.1:6379)
   ```

7. **Test results:**
   - `check_docs`: OK.
   - `unittest`: 58 tests OK.
   - `pnpm check`: exit 0; unit run `Test Suites: 23 passed`, `Tests: 452 passed`. The 4 ESLint warnings are pre-existing, in non-supplier files.
   - HTTP integration: `Test Suites: 6 passed`, `Tests: 73 passed` (existing suites stay green). Supplier: pipeline 7 and admin 5.
   - The end-to-end path is proven with real Postgres, Redis locking, the `supplier_sync` module, the admin routes, the scheduler and the real `runImport`. It covers:
     - draft products created under `acme-e2e:*`, a repeated run as a no-op, and seed products untouched
     - a stock-only run, and an older out-of-order update that is stale and not applied
     - a concurrent run getting 409 while another domain runs
     - interruption leaving a partial run, then recovery from the checkpoint
     - abandoned-run cleanup, a pause, and reactivation through the scheduler
     - 401 without auth and with a publishable key on all 17 routes, and 404 under `/store`
     - strict bodies, a secret value never present in any response, static routes not shadowed by `:id`, and 429 over the limit
   - Property tests (`fast-check`):
     - backoff is monotone and bounded
     - due selection never goes over the maximum and selects only due runs
     - `succeeded` implies a complete fetch, no failures and quarantine under the ratio
     - the quality score is deterministic, an integer and within 0..100

8. **Coverage (actual runs):**

   | Path                        | Unit lines / branches                                                                   | HTTP integration lines / branches                             |
   | --------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
   | `lib/supplier/orchestrator` | run.ts 91.6 / 85.5; schedule.ts 98.9 / 90.9; metrics.ts 100 / 88.2; status.ts 100 / 100 | folder 78.6 / 61.1; store.ts 78.3 / 69.6; lock.ts 73.9 / 57.1 |
   | `lib/supplier/quality`      | rules.ts 100 / 95.9; refresh.ts 94.6 / 78.9; export.ts 100 / 72.7                       | content.ts 0 (see 9)                                          |
   | `api/admin/ac/suppliers/**` | —                                                                                       | folder 83.3 / 53.3; each route 80–100 lines                   |
   | `modules/supplier-sync`     | 100 lines                                                                               | —                                                             |

   No combined report was produced; the two runs are reported separately as measured.

9. **Known defects / gaps:**
   - `quality/content.ts` has a unit test with a mocked container (2026-12-01); its first real-Medusa run comes with the wiring slice.
   - The e2e test uses fakes for the registry, connector, mapper, stock, cost and links, plus a minimal canonical-to-catalogue adapter onto `runImport` (C owns the real one). The AG-004-03 test server is not used yet.

10. **Remaining work:** wire the real B/C/D implementations into `supplierPipelinePorts`. Then re-point the e2e test at the AG-004-03 test server and the real mapping, stock and cost services, and add the stock-only byte-identical content check once D's real inventory write exists.

11. **Risks:** if B/C/D method names differ from the ports, adapters are needed (small). Admin manual runs answer only when they finish; the connector limits (5 MB, `max_pages`) and the 30-minute run budget bound them.

12. **Dependencies:** AG-004-03 (registry, connectors), AG-004-04 (`CatalogueSync`, links), AG-004-05 (`StockSync`, `CostSync`, offers, alerts). No new dependency; `fast-check` was already approved.

13. **Confidence and limitations:** high for the orchestration rules, locks, scheduler and admin surface, which are tested on real infrastructure; medium for the wiring, which waits on upstream code. No real supplier, credential, endpoint or paid API was used. Token figures: n/a (not reported).

14. **Git:** branch `claude/project-thread-xynvqv`, PR linked in the programme CEO thread.

## Change log

- 2026-11-30 AG-004-06: first report.
- 2026-12-01 AG-004-06: CEO follow-ups: derived results apart (D3), content.ts and scheduler job unit tests (the `src/jobs/` 100 % threshold from #47).
- 2026-12-01 AG-004-06: review fixes AG8-23..26, AG8-30 and security M1, M2, L2, L3, L5.
- 2026-12-01 AG-004-06: security re-review (no connector-context fallback, SyncError-only 4xx mapping) and AG8-35; main merged after #50.
