# Completion report — AG-012-02

Status: agent-reported, awaiting lead review
Owner: CEO

Evidence class of everything below: **agent-reported** (run by the AG-012-02 worker thread in a cloud session, 2026-12-11, base `claude/prompt-009-015-wave-1` at `c39b4e8`). Nothing here is marked verified; the lead's independent review decides that. No independent reviewer subagent was run in this thread (the brief names an Opus reviewer; the lead runs it).

1. **Assignment:** PROMPT-012 AG-012-02, price proposals, governed apply, history, rollback, competitor interface, experiment designs, alerts ([brief](briefs/AG-012-02-brief.md), [contract](../../../architecture/commerce-operations.md) 7.3 DRAFT with 1-3, 2.5, 6.1, 7.1, 7.2, 9.1, 11; [product-lifecycle.md](../../../architecture/product-lifecycle.md) 7.2). Checklist rows P012-04..P012-07.

2. **Work completed:**
   - **Module `ac_pricing`** (`src/modules/pricing/`), five models: `price_proposal`, `price_history`, `pricing_alert`, `competitor_observation`, `price_experiment`; one migration. Generated writers removed; every write is a service method with SQL scoped by `store_id`; proposal status changes are conditional updates (`proposed → applying → applied`, `proposed → rejected`, `proposed|applying → stale`, `applying → proposed` after a certain write failure). `price_history` and `competitor_observation` are insert only by database triggers (UPDATE, DELETE, TRUNCATE raise). `price_history.prev_history_id` chains the changes of one price with a unique index `(store_id, variant_id, coalesce(region_id,''), prev_history_id) NULLS NOT DISTINCT`, so two concurrent appends on one price cannot both succeed. One open alert per dedupe key (partial unique index).
   - **Pure rules** (`src/modules/pricing/rules.ts`): request schemas (zod, strict; `now` and `last_change_at` are never taken from the caller), exact major→minor conversion for Medusa amounts (property-tested), `checkProposal` (margin ≥ rule minimum at the new price for every source, price bounds, and for admin prices also step limit and cooldown), `evaluateAlerts`, governance params. Margins come from `recommendPrice(...).current_margin_bp` at the price in question, so `src/lib/pricing` is used unchanged.
   - **Item 1, proposals** (`workflows/pricing/propose.ts`): `mode: "recommendation"` runs `recommendPrice` with the server's current store price and last change from `price_history`; `mode: "admin"` takes the admin's price plus a reason code (no free text). Both need cost model, rule set and evidence and store a preview (old/new price, change, margins, reasons, assumptions, labels incl. `TEST CONFIGURATION`, label `estimated`, risk). Refusals are 409 with reason codes and the preview.
   - **Item 2, governed apply** (`workflows/pricing/apply.ts`): `GovernancePort.authorize` for `price.apply` with params `{store_id, variant_id, region_id, currency, expected_current_minor, new_minor}`, `effect_mode: "live"`, key `price.apply:<proposal id>`; only `allow` continues (403 `governance_denied` / `approval_required` otherwise). Then claim, then under a lock per price: compare the live store price with the expected one (409 `price_changed`, proposal `stale`, `confirm(failed)`), write through `StoreSetup.setStorePrices` (the store_launch service), read back, append history and mark applied in one transaction, `confirm(succeeded)`; a read-back mismatch is recorded as `verification: "mismatch"`, `confirm(uncertain)` and an exception. Write failures are classified by a read-back: certainly not written → proposal reopened; written → recorded; unknown → stale, `confirm(uncertain)`, exception. Crash after the claim is finished by the next apply of the same proposal. Orders are never touched (HTTP test: an order line keeps its unit price).
   - **Item 3, rollback**: a new proposal (`source: "rollback"`) back to the entry's old price, checked with the cost data of the proposal that made the change; applied like any proposal; history is only appended.
   - **Item 4, competitor data** (`workflows/pricing/competitors.ts`): a source bound under `pricing_competitor_source` must be `status: "authorised"` with `kind` `live`/`simulation`; default and any malformed binding is `unavailable`. Rows are untrusted: validated, filtered to the asked variants, stored with their `kind`; never scraped, never an apply input.
   - **Item 5, experiments**: design records only (`design | cancelled`); `POST .../start` always answers 403 `decision_required`.
   - **Item 6, alerts** (`workflows/pricing/alerts.ts`, job `src/jobs/pricing-alerts.ts` hourly at :17): per price key the newest non-rejected proposal's cost data against the live store price: `margin_below_minimum` (high), `cost_data_missing` (incomplete cost model, or cost data older than `PRICING_COST_MAX_AGE_S`, default 7 days), `exchange_rate_stale` (the proposal's `exchange_rate` older than its `exchange_rate_max_age_s` by `isRateFresh`). Writes alerts and opens one exception per new alert through `EXCEPTION_PORT_KEY`; resolves alerts whose condition is gone. Never changes a price.
   - **Routes** under `/admin/ac/pricing`: `proposals` (GET, POST), `proposals/:id` (GET, live dry-run preview), `proposals/:id/apply`, `proposals/:id/reject`, `history` (GET), `history/:id/rollback`, `alerts` (GET), `alerts/run`, `competitors` (GET), `competitors/collect`, `experiments` (GET, POST), `experiments/:id/start`, `experiments/:id/cancel`. Every POST needs an existing signed-in admin user (API keys and deleted users 403, tested); every call is store-scoped (store B gets 404 for store A's records, tested).

3. **Files created:** `apps/backend/src/modules/pricing/**` (index, errors, rules, service, 5 models, migration `Migration20261211182726.ts` + `.snapshot-ac-pricing.json`, module spec `__tests__/storage.spec.ts`), `apps/backend/src/workflows/pricing/**` (store-prices, propose, apply, alerts, competitors; `__tests__/` with fixtures, fakes and 6 unit specs), `apps/backend/src/jobs/pricing-alerts.ts`, `apps/backend/src/api/admin/ac/pricing/**` (shared + 13 route files), `apps/backend/integration-tests/http/pricing.spec.ts`, this report.

4. **Files modified:** only in the final wiring commit `chore(AG-012-02): wiring for integration`: `apps/backend/medusa-config.ts` (one module entry `./src/modules/pricing` at the end of `modules`) and `apps/backend/src/api/middlewares.ts` (one import of `PRICING_PATH`, `pricingAdminRateLimit`; one matcher `${PRICING_PATH}/*` for GET and POST after the supplier-orders entries).

5. **Important decisions (interpretations for the lead):**
   - **Module key `ac_pricing`, not `pricing`.** `pricing` is Medusa's own pricing module (`Modules.PRICING`); registering under it broke app start (found by the HTTP run). Path stays `src/modules/pricing/` as the brief owns it.
   - **Fifth model `price_experiment`** in the owned module path; the brief lists four models but item 5 needs a design record.
   - **Price columns are int4** (`model.number()`), cap 2,147,483,647 minor units, as AG-009-01 did.
   - **One governance key per proposal** (`price.apply:<id>`), not per attempt: a proposal is applied at most once, so a repeat after `allow` must return the same allow (crash recovery); after `deny` or `require_approval` nothing is stored and the next call is evaluated afresh.
   - **`effect_mode: "live"`** for apply: writing the store price list is the real effect. With the real governance module, `price.apply` (level 0, no `simulation_level`) is always denied outside production with a decision; tested against the real module in the HTTP spec.
   - **No governance call for creating proposals.** Only signed-in admins create proposals (internal, no customer effect). Runtime agents (wave 3) must go through `price.propose`.
   - **No exception on a governance deny** at apply (level 0 is the normal state; the admin gets 403 at once). Exceptions are opened for uncertain writes, verification mismatches and alerts.
   - **Exception kind `price_changed`** for all pricing exceptions, with `reason_code` `price_write_uncertain`, `price_verification_mismatch`, `margin_below_minimum`, `cost_data_missing` or `exchange_rate_stale`; the frozen `ExceptionKind` list has no pricing kind.
   - **Cost data comes with the proposal** (`inputs` + `cost_observed_at`); there is no cost store for store prices yet. The alerts job therefore checks only prices that have a proposal.
   - **Store price key** = store, variant and optional `region_id` rule, EUR (lifecycle 7.2). A proposal needs an existing store price (409 `store_price_missing`); first prices stay with PROMPT-007 setup/launch.
   - **Admin prices keep all rules except the rounding grid**; rollbacks keep margin and bounds but skip step limit and cooldown.
   - **Concurrency** = lock per price (Medusa locking module, 423 `price_busy`) + compare with the expected price inside the lock + the history chain index. `StoreSetup.setStorePrices` takes its own per-store lock inside ours (different key).

6. **Tests performed (exact commands, from `apps/backend`, Node 26.15.0, Postgres 16, Redis local):**
   - `pnpm typecheck`
   - `pnpm lint`
   - `pnpm test:unit`
   - `DB_HOST=localhost DB_USERNAME=postgres DB_PASSWORD=<local> pnpm test:integration:modules -- src/modules/pricing`
   - `DB_HOST=… REDIS_URL=redis://localhost:6379 pnpm test:integration:http -- integration-tests/http/pricing.spec.ts`
   - coverage of the module service: `TEST_TYPE=integration:modules NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand --forceExit --coverage --collectCoverageFrom='src/modules/pricing/**/*.ts' … src/modules/pricing`
   - `python3 scripts/check_docs.py` (from the repo root)

7. **Test results:**
   - typecheck: no errors. lint: 0 errors, 5 warnings, all in files this task did not touch.
   - unit: 123 suites, 4143 tests passed (81 of them new, 6 suites); repository coverage thresholds held (`src/jobs/` 100 % lines and branches).
   - module: 12 passed (idempotent create, store isolation, status rules, two concurrent applies of one proposal → one history entry, history chain under 3 concurrent appends never shares a previous entry, insert-only triggers, alert dedupe and resolution, snapshots, observations, experiments).
   - HTTP: 15 passed (403 for API keys and deleted users on every decision route; propose → apply → verify → history with the bound governance params and `confirm`; **two concurrent applies on one price: one 200, one 409 `price_changed`, one history entry**; price changed elsewhere → 409; existing order keeps its unit price; margin refusal; reject; deny and require_approval; the real governance module denies `price.apply`; rollback restores the price and appends history; store isolation; alerts with exception through the bound port; competitor source unavailable by default and a simulation source labelled; experiments cannot start).
   - Coverage (real runs): `src/modules/pricing/rules.ts` 100 % lines / 100 % branches (unit); `src/workflows/pricing/` 98.7 % lines / 94.1 % branches (unit); `src/jobs/pricing-alerts.ts` 100 / 100 (unit); `src/modules/pricing/service.ts` 96.2 % lines / 70.1 % branches (module run; the missed branches are mostly `?? null` row mappers); routes 87-100 % lines in the HTTP run.

8. **Known defects:** none known. Not tested: a real process crash between claim and write (covered by unit tests of the recovery path only); the region-rule price path over HTTP (unit-tested in `MedusaStorePrices.read`).

9. **Remaining work:** lead review; the contract text below; new exception kinds and event names if the lead wants them; a cost-data source per store price so alerts cover prices without a proposal (later package).

10. **Risks:** high (customer prices). Mitigations: governance level 0 denies every live apply until an owner decision; optimistic concurrency in three layers; write only through store_launch; history insert-only; no automatic price change anywhere.

11. **Dependencies:** wave 1 interfaces only: `GovernancePort` (`resolveGovernance`), `ExceptionPort` (`EXCEPTION_PORT_KEY`), `src/lib/pricing` (`recommendPrice`, `ratioBp`), `src/lib/currency` (`isRateFresh`, `exchangeRateSchema`), PROMPT-007 `store_launch` (`getStore`, `StoreSetup.setStorePrices`) and Medusa pricing reads. No change to any of them.

12. **Confidence and limitations:** medium-high for the apply path (unit, module and HTTP concurrency tests); simulated or fake parts: governance is a fake port in most tests (the real module only in the deny test), exceptions a recording port, competitor data a simulation source in one test, all cost data synthetic fixtures. Nothing reached Stripe, a supplier or a customer.

13. **Recommended next steps — contract text proposed (for v1.3, section 7.3):**
    - `price_proposal {id, store_id, variant_id, region_id?, currency, market, current_minor (expected), proposed_minor, source: recommendation | admin | rollback, reason_code, status: proposed | applying | applied | rejected | stale, preview, inputs {cost_model, rule_set, evidence, exchange_rate?, exchange_rate_max_age_s}, cost_observed_at, rollback_of_history_id?, idempotency_key, created_by, decided_by?, decided_at?, policy_version?, approval_id?, conflict_minor?}`; module key `ac_pricing`.
    - `price_history {…, old_minor, new_minor, proposal_id unique, prev_history_id (chain, unique per price), applied_by, applied_at, policy_version, approval_id?, verification: verified | mismatch, verified_minor}` insert only.
    - `price.apply` params `{store_id, variant_id, region_id, currency, expected_current_minor, new_minor}`, key `price.apply:<proposal_id>`, `effect_mode: "live"`; 409 `price_changed` with `{expected_minor, current_minor}`; 423 `price_busy`.
    - Pricing alerts `margin_below_minimum | cost_data_missing | exchange_rate_stale`; propose `ExceptionKind` additions `pricing_margin_low` and `pricing_data_stale` (currently `price_changed` + reason code).
    - Proposed events (not emitted yet, need a CEO line in 2.4): `ac.pricing.price_applied`, `ac.pricing.alert_raised`.
    - Proposed catalogue action for later: `price.experiment.start` (restricted, external, 0).

14. **Git branch and commit reference:** `task/AG-012-02-price-proposals` from `c39b4e8`; head and commit list in the lead message. Wiring is the last commit.

## Change log
- 2026-12-11 AG-012-02 worker: created.
