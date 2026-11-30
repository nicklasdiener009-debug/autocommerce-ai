# Completion report — AG-004-05

Status: authoritative
Owner: CEO

1. **Assignment:** [AG-004-05 brief](AG-004-05-brief.md): stock-only and cost-only synchronisation, contract sections 8 and 9 of [the pipeline contract](../../../architecture/supplier-pipeline.md), implementing `StockSync` and `CostSync` from `contract.ts`. Checklist rows K-01..K-10, P-01..P-09.

2. **Work completed:**
   - Module `supplier_offer` with `supplier_offer`, `supplier_cost_history`, `supplier_price_alert`, one migration, registered in `medusa-config.ts`. Amounts and basis points are integer decimal strings; Medusa IDs are plain strings (ADR-0002).
   - `src/lib/supplier/sync/`: `createStockSync` (`applyStock`, `markStale`) and `createCostSync` (`applyCosts`, `markStale`, `acknowledgeAlert` for AG-004-06's price-alert route), behind narrow ports (`SupplierLookup`, `VariantLinkLookup`, `InventoryPort`, `OfferStore`). `supplierSyncServices(container, overrides?)` wires the production adapters: the offer module, Medusa inventory at the catalogue import stock location through `createInventoryLevelsWorkflow` / `updateInventoryLevelsWorkflow`, the registry's `getSupplier` (module `supplier`) and `supplier_catalogue.findVariantLinks`. Overrides let the orchestrator and tests pass lookups until AG-004-02 and AG-004-04 merge.
   - Stock: all four ordering modes (configured mode is required per observation, else `ordering_key_missing`); equal key is a no-op; older is `stale_update`; `arrival` rejects a run older than the newest applied run (`stale_run`); supplier timestamps more than 1 h in the future are rejected (they would block all later updates). State-to-level table of section 8; ownership re-checked against `product.external_id` (`not_owned` for seed, admin and other sources); defensive validation (`invalid_quantity`, `conflicting_stock`, `invalid_state`, `supplier_mismatch`); empty feed throws `empty_feed` unless declared valid; `full_reconciliation` only with `stock_full_snapshot` and a complete snapshot (absent offers become `unknown`, level unchanged, never 0); `markStale` flags only. Medusa is written first, then the offer; a failing batch is retried item by item so one bad item cannot block the rest.
   - Cost: stored only on `supplier_offer`, never in Medusa (the file has no Medusa import). History row only on change, with integer basis points; repeated identical observations only refresh `cost_observed_at`. Alerts `cost_increase`, `cost_decrease`, `cost_change_over_threshold` (per-supplier threshold, default 1,000 bp), `currency_changed`, `cost_missing` (complete snapshot + `prices_full_snapshot` only), `cost_invalid`, `cost_stale`; flag alerts are not duplicated while open. Suspicious changes (over threshold, currency change, change of the VAT basis) are held as `pending` on one alert per offer; `acknowledgeAlert(id, accept|reject, actor)` applies or drops it, and refuses to apply a pending value older than the current cost evidence (`superseded`). A later normal change supersedes an open pending alert.
   - Integration test `supplier-stock-cost.spec.ts` (real Postgres/Redis, products created by the existing catalogue importer under the supplier's source ID).

3. **Files created:** `apps/backend/src/modules/supplier-offer/{index.ts,service.ts,models/*.ts,migrations/Migration20261129200925.ts,migrations/.snapshot-supplier-offer.json}`, `apps/backend/src/lib/supplier/sync/{index,ports,ordering,batch,stock,cost,medusa}.ts`, `apps/backend/src/lib/supplier/sync/__tests__/{fakes.ts,stock,cost,property,ordering}.unit.spec.ts`, `apps/backend/integration-tests/http/supplier-stock-cost.spec.ts`, this report.

4. **Files modified:** `apps/backend/medusa-config.ts` (one module entry at the end of `modules`). Nothing else.

5. **Important decisions** (CEO please confirm or change the contract):
   - **D1, level evidence for `unknown` (contract section 8 vs 16).** "Unknown → no change" plus "older = not applied" makes the final level depend on arrival order (seq 1 says 0, seq 2 says unknown: in order the level is 0, reversed it stays at the old value). The property test found this. I track two keys per offer: the newest state (any observation) and the newest **level evidence** (observations whose state sets a level). An observation older than an `unknown` state but newer than the level evidence still sets the level (result `applied`, code `level_from_older_state`); the state stays `unknown`. Order-independence holds and the safer value (the latest known quantity) wins. Proposed contract wording: "Older than both the stored state and the stored level evidence = `stale_update`."
   - **D2, `feed_generated_at` and `run_started_at`.** `StockSync`/`CostSync` opts have no place for the feed time (`feed_timestamp`) or the run start (`arrival`). The implementations accept both as extra optional opts (`StockApplyOptions`, `CostApplyOptions`); `arrival` falls back to each `observed_at`. Proposal: add both to the opts types in `contract.ts`.
   - **D3, extra results.** Full reconciliation and `cost_missing` append results without an input observation (`absent_from_snapshot`, `cost_missing`); the orchestrator should not count them as fetched records.
   - **D4.** `in_stock` without a quantity is stored as `unknown`. A change of `cost_includes_vat` with the same amount is a suspicious change (type `cost_change_over_threshold`, code `vat_basis_changed`). An invalid RRP rejects the observation. Two observations with the same key and different values: deterministic winner within a batch, first stored wins across runs (`order_key_equal_conflict`). Sequences compare numerically when both are digit strings, else by code point.
   - Unlinked observations store nothing (`not_linked`); stock and cost runs may run in parallel on one offer (separate columns; offer creation tolerates the unique-index race).

6. **Tests performed:** `python3 scripts/check_docs.py`; `python3 -m unittest discover -s scripts/tests -v`; `pnpm check` (format, lint, typecheck, unit tests, build); `FC_RUNS=2000` property run; `pnpm --filter @autocommerce/backend test:integration:http` with `DB_HOST=127.0.0.1 DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://127.0.0.1:6379`.

7. **Test results:** see the PR for the command output. Summary: check_docs exit 0; scripts 58 tests OK; `pnpm check` exit 0 (unit 428 passed before the ordering tests were added, then 48/48 in `lib/supplier/sync`; lint 0 errors, 4 pre-existing warnings in other modules); property tests pass at 2,000 runs each; integration results in the PR.
   Unit coverage (lines / branches): `stock.ts` 96.6 / 93.6, `cost.ts` 97.0 / 87.6, `ordering.ts` 96.9 / 96.9, `batch.ts` 98.3 / 56.5, `ports.ts` 100 / 100; `medusa.ts` is covered by the integration test only (figures in the PR).

8. **Known defects:** none found. The property tests first failed twice (D1 above, and a test threshold too small for pending review); both resolved.

9. **Remaining work:** wire the real registry and `supplier_catalogue` lookups once AG-004-02 / AG-004-04 merge (no code change expected if `getSupplier` and `findVariantLinks` keep their brief signatures); AG-004-06 calls the services, records events and exposes `acknowledgeAlert` through `POST /admin/ac/suppliers/price-alerts/:id`.

10. **Risks:** an absurd supplier sequence (for example a huge number) blocks later updates of that variant until an operator intervenes; timestamps are bounded (1 h future skew), sequences are not. Cost alerts per change can be noisy for volatile suppliers (open informational alerts accumulate until acknowledged).

11. **Dependencies:** `contract.ts` v1.0 types; AG-004-02 `getSupplier`; AG-004-04 `findVariantLinks`; catalogue import stock location (`CATALOGUE_IMPORT_STOCK_LOCATION`, default "Demo warehouse (virtual)").

12. **Confidence and limitations:** high for the rules covered by unit, property and integration tests. Local runs used PostgreSQL 16 from apt (the stack pins 17; CI uses 17). No real supplier, no network, no paid API. Token figures: n/a (not reported).

13. **Recommended next steps:** CEO decides D1 and D2 (contract change); AG-004-06 integrates.

14. **Git branch and commit:** `claude/project-thread-vojmli`; PR link in the CEO thread.
