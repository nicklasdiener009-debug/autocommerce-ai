# Completion report — AG-014-01

Status: agent-reported, awaiting lead review
Owner: CEO

Evidence class of everything below: **agent-reported** (AG-014-01 worker thread, cloud session, 2026-12-11). Store activation, orders and exchange rates in tests are **simulated**. Nothing here is marked verified; the lead's review decides that.

1. **Assignment:** PROMPT-014 AG-014-01, store registry, provisioning, isolation tests, localisation, regional routing ([brief](briefs/AG-014-01-brief.md), [contract](../../../architecture/commerce-operations.md) sections 1-3, 2.3, 6.1, 9.1, 9.2, 11). Base `c39b4e8`, then `origin/main` `d60a524` (wave 1, PR 98) merged in (merge commit, no rebase).

2. **Work completed:**
   - Pure rules in `src/lib/store-registry/`: status machine (`draft | staging | active | paused | archived`; `active` never a plain transition), provisioning spec (zod, cross-checked against `src/lib/markets` and `src/lib/currency`; `store_profile` limits it to one primary market and EUR), provisioning preview planner, storefront config schema and allow-list projection, localisation status rules and publish gate, regional routing input, cross-store report, exact Medusa major-to-minor conversion.
   - Module `store_registry` (3 tables, 1 migration): `store_registry_entry` (one per store, keyed by `store_id` = `store_profile.id`, also holds `sales_channel_id`; brand, niche, status, markets, languages, currencies, policy refs, automation policy refs, storefront config, supplier rules, spec key, version), append-only `store_registry_event`, `localisation_status` (unique per store, product, locale). Generated writers disabled; every query filters by store in SQL; row lock per entry for status, config and localisation writes.
   - Workflow `provision-store` (preview → validation → store_launch `StoreSetup.createStore` → registry entry in `draft`/`staging`), idempotent and resumable, no compensation (documented). `activateStore`: local checks (status, store_launch setup rules) → `store.activate` via `resolveGovernance` → act only on `allow` → `confirm`. A failed attempt burns its key; a confirm failure after the change is logged, never reported as failure.
   - Admin routes `/admin/ac/stores`: list, provision, preview, report, `:id` (entry, profile, setup problems), status, activate, storefront-config, supplier-rules, localisation (+ gate), orders (store-scoped Medusa reads, no personal fields), events. Store route `GET /store/ac/storefront-config` (lead-approved 18:32Z): store only from the publishable key's single channel; zero or several channels 400; unregistered, draft or archived 404.
   - Isolation spec covering orders, supplier orders, exceptions, ledger + reconciliation runs, support cases, governance reservations and the registry's own data, each with a positive control in B's own scope.
   - Independent review (subagent, SHA `3116699`): 13 findings (1 high = missing unit/module tests, 3 medium, 9 low). All fixed in `429b7ee` and later commits, except finding 10 (product not checked against the store's sales channel; see 8).

3. **Files created:** `apps/backend/src/lib/store-registry/**` (10 files + unit spec), `src/modules/store-registry/**` (service, index, 3 models, migration `Migration20261211185213` + snapshot, module spec), `src/workflows/store-registry/{index,logic,provision}.ts`, `src/api/admin/ac/stores/**` (13 route files + `shared.ts`), `src/api/store/ac/storefront-config/{route,shared}.ts` + unit spec, `integration-tests/http/store-registry.spec.ts`, `integration-tests/http/store-isolation.spec.ts`, this report.

4. **Files modified:** only the wiring commit `chore(AG-014-01): wiring for integration`: `apps/backend/medusa-config.ts` (module `./src/modules/store-registry`, key `store_registry`, appended at the end of `modules`) and `apps/backend/src/api/middlewares.ts` (two imports; `STORES_PATH` and `${STORES_PATH}/*` GET/POST with `storesAdminRateLimit`; `STOREFRONT_CONFIG_PATH` GET with `storefrontConfigRateLimit`).

5. **Important decisions (Contract text proposed for v1.3+):**
   - 9.2: `store_registry_entry` holds both `store_id` (= `store_profile.id`) and `sales_channel_id` (copied once from the profile, unique, never changed). `findEntryByChannel(sales_channel_id)` maps wave 1 store keys to the registry; `resolveStoreId` in `src/lib/ops/store.ts` can wrap it.
   - 9.2: status transitions without governance: draft→staging|archived, staging→draft|archived, active→paused, paused→staging|archived; `store.activate` from staging (first) or paused (recovery). Archived is final. Pause needs a signed-in admin user, no governance.
   - 9.2: `store.activate` request: actor admin, `store_id`, `market` = primary market, resource `{type: "store", id}`, `effect_mode: "live"`, `risk: "high"`, params `{store_id, spec_key, from_status}`, idempotency key `store.activate:<store_id>:<client key>`. A key whose attempt failed is never reused (409 `idempotency_key_reused`).
   - 9.2: registry status does not change store_launch `publication_enabled` or the sales channel. Activation and pause are registry facts only; tying them to publication is a lead decision (see 9).
   - 9.2: the store route serves `staging`, `active` and `paused` stores with their status (so a paused storefront can show it is closed); `draft` and `archived` are 404.
   - 9.2 localisation: `missing | machine_draft | reviewed` per store, product and locale (locale must be a store language). `machine_draft` from anyone (jobs, API keys); `reviewed` only by an admin user and only for the exact draft `content_hash`; a new draft resets the review. Gate: publishable only when every store language is `reviewed`.
   - 9.2 regional routing: `regionalRoutingInput(input, {store_markets, markets, rules})` intersects each offer's `ships_to` with the market's `supplier_eligibility.ships_to` (unknown stays unknown), removes suppliers the store blocks for that market (listed in `excluded`), refuses a destination outside the store's markets (409 `destination_not_in_store_markets`). `routeOrder` unchanged.
   - 9.2 reporting: compare in one reporting currency; same currency as is; otherwise convert with `selectRate` + `convert` and print rate version and source; no or stale rate = `unknown`, left out of the total, never substituted. Rate source `simulation*`/`sim`/`mock` labels the value `simulated`, others `estimated`; total label = weakest row label. Revenue = Medusa order `total` of non-canceled orders per sales channel, exact conversion, more than 1000 orders = `incomplete`.
   - New error codes: `provisioning_invalid` (409, with `problems`), `activation_requires_governance`, `invalid_transition`, `version_conflict`, `idempotency_key_reused`, `store_exists`, `locale_not_in_store`, `nothing_to_review`, `review_stale` (409), `publishable_key_scope_invalid` (400), `store_not_found`, `order_not_found`, `product_not_found` (404).

6. **Tests performed (exact commands, from `apps/backend`):** `npx tsc --noEmit -p .` (= `pnpm typecheck`); `pnpm lint`; `pnpm test:unit`; `TEST_TYPE=integration:modules ... jest src/modules/store-registry --coverage`; `TEST_TYPE=integration:http ... jest integration-tests/http/store-registry.spec.ts integration-tests/http/store-isolation.spec.ts --coverage` (local Postgres 16 and Redis, after merging `d60a524`); `python3 scripts/check_docs.py`.

7. **Test results:** typecheck clean. Lint 0 errors, 5 warnings, none in AG-014-01 files. Unit: 121 suites, 4161 tests passed, thresholds met (exit 0). Module: 7/7 passed. HTTP: store-registry 11/11, store-isolation 7/7 + 1 todo (campaigns). Coverage: `lib/store-registry` (unit) 99.59 % lines, 98.62 % branches; `modules/store-registry/service.ts` (module run) 97.19 % lines, 74.8 % branches; store route 100 %; HTTP run over all AG-014-01 folders 90.34 % lines, 61.93 % branches. The branch gaps are defensive input checks in the service and route error paths.

8. **Known defects:** localisation accepts any existing product id, not only products sold in the store's sales channel (imported drafts are not linked until publish, AG-007-06), and `content_hash` is asserted by the caller, not computed from stored text. Campaign isolation is a todo until the PROMPT-013 wave 2 module exists. Governance list routes return all stores when `store_id` is omitted (observed, wave 1 behaviour, not changed here).

9. **Remaining work (lead):** decide whether pause/activate should switch store_launch publication; wire `localisationGate` into the publication path (store_launch/lifecycle publish) so unreviewed text cannot be published; call `regionalRoutingInput` in `createSupplierOrdersForOrder` before `routeOrder`, with the store's registry supplier rules; support's `storeScope` could accept acstore ids via `findEntryByChannel`.

10. **Risks:** high-risk area (isolation). The header/query store scope of wave 1 routes is a data partition, not an authorization boundary (any admin user may pick any store), as documented in support's `shared.ts`.

11. **Dependencies:** store_launch (`StoreSetup`, `store_profile`), governance port (`store.activate` in the catalogue, level 0), `src/lib/markets`, `src/lib/currency`, `src/lib/order-ops/routing` types. No new packages.

12. **Confidence and limitations:** high for the registry and isolation of the areas tested; activation on `allow` is proven with a fake port (the real module denies level 0, also tested). No real exchange rates, no real stores, no deploy.

13. **Recommended next steps:** lead review incl. security; freeze the 9.2 text above; add campaign isolation when the module exists.

14. **Git branch and commit reference:** `task/AG-014-01-store-registry`; head SHA in the lead message (wiring commit is last).

## Change log
- 2026-12-11 AG-014-01 worker: first report.
