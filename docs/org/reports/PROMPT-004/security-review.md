# PROMPT-004 security review (AG-004-07)

Status: record
Owner: CEO

Copied into the repository on 2026-12-01 by the programme CEO from the reviewer's working file, unchanged apart from this header. The review began as draft 1 and ends with the SEC-02 final pass on #60.

Date: 2026-12-01. Reviewer: AG-004-07. Brief: `docs/org/reports/PROMPT-004/AG-004-07-brief.md` on main 1a59795.

## Scope and heads reviewed

| PR | Workstream | Head reviewed |
|---|---|---|
| #48 orchestration, scheduler, metrics, quality, admin API | AG-004-06 | 0b22f23 |
| #49 stock and cost sync | AG-004-05 | 1beeedd |
| #50 registry, safe HTTP client, connectors | AG-004-03 | d283959 |

Priorities: SSRF and secrets handling, then the rest of the brief's checklist. Method: reading the code of each PR's diff against main. No tests were run and nothing was changed (R0). PR #46 (normalisers, HTML handling) is out of this pass.

## Verdict

**No Critical and no High findings.** Three Medium findings need a fix or owner acceptance before acceptance; six Low findings and two wiring notes.

## Findings

### M1 (Medium) Orchestrator uses one shared HTTP client: run timeout cannot cancel requests, one rate limiter for all suppliers
- **Where:** #48 `apps/backend/src/lib/supplier/orchestrator/run.ts:499-508` (ctx.http = `ports.http`), `ports.ts:206`; #50 `http/client.ts:57-70,278,574,623` (signal and limiter are fixed when the client is created); contract `SafeHttpClient`/`HttpRequest` have no per-request signal.
- **Scenario:** once wired, every run gets the same `ports.http`. The run budget abort (`ctl.abort()`, run.ts:442) sets `ctx.signal`, but the client only watches the signal it was built with, so a hanging supplier keeps the run in retry sleeps (up to 3 x 300 s Retry-After) and 120 s requests long after the 30 min budget. The client's token bucket is keyed by the one `supplierId` it was built for, so supplier A's limit applies to supplier B (too strict or too loose; the supplier rate limit is not enforced per supplier).
- **Fix:** build the context per run with #50's `createConnectorContext({ supplier, run_id, logger, signal: ctl.signal, upload })` (or add `ports.httpFor(supplier, signal)`), and drop `http` from `SupplierPipelinePorts`. Add a unit test that aborting the run rejects an in-flight `get`.

### M2 (Medium) Lock lease is not renewed during the final apply; live runs can be marked abandoned and full-snapshot runs can overlap
- **Where:** #48 `run.ts:518-526` (renewal only between pages), `run.ts:594-596` (budget timer cleared before apply), `run.ts:609-656` (catalogue collect-all and full-snapshot stock/cost apply once at the end), `lock.ts:11` (300 s lease), `schedule.ts:146-161` (cleanup treats a free lock as abandoned).
- **Scenario:** a full-snapshot stock feed of 50,000 rows is fetched, then `applyStock` runs longer than 300 s. The lease lapses; the next scheduler tick sees the lock free and marks the live run `failed`/`abandoned` (counts towards the `failing` streak); a manual or scheduled stock run of the same supplier can now take the lock and reconcile in parallel. The first run's final `updateRun` then overwrites the abandoned status. Catalogue runs are still protected by the `catalogue-import:<source>` lock inside `runImport`; stock and cost runs have no second lock. The apply phase also has no time bound.
- **Fix:** renew the lease on a heartbeat timer (e.g. every 60 s, same owner) for the whole run including apply, and stop the run with `lock_lost` if a renewal fails; keep the budget timer running through apply. Test: fake lock with 1 s TTL and a slow apply.

### M3 (Medium) Price-alert accept is a read-then-write race (cost rollback, double accept)
- **Where:** #49 `apps/backend/src/lib/supplier/sync/cost.ts:460-547` (`acknowledgeAlert`); called from #48 `api/admin/ac/suppliers/price-alerts/[id]/route.ts:20` without the cost lock.
- **Scenario:** an operator accepts an alert while a cost run is applying. `acknowledgeAlert` reads the alert and offer, the cost run commits a newer cost, then the accept commits the older pending cost: supplier cost rolls back to stale data (the freshness check ran on the stale read). Two clicks on accept both see `open` and write two history rows. Selling prices are not affected, but cost history and margin inputs lose integrity.
- **Fix:** do the reads and writes in one transaction with `SELECT ... FOR UPDATE` on the alert and offer (or a conditional update `where status = 'open'` plus an unchanged `cost_order_at`), or take `supplier-sync:<supplier>:cost` in the admin route and answer 409 while a cost run holds it. Test with two concurrent accepts and accept-during-run.

### L1 (Low) Any `SUPPLIER_*` variable can be bound as a secret of any supplier; allow-list is global
- **Where:** contract `SECRET_REF` (`contract.ts:14`), #50 `modules/supplier/schema.ts:26`, `http/client.ts:134-143`, `connectors/secrets.ts:12-18`.
- **Scenario:** an admin (or a stolen admin token) sets supplier A's `secret_ref` to `SUPPLIER_B_API_KEY` and sends it to A's host, or to a config variable (`SUPPLIER_API_HOSTS`, `SUPPLIER_FEED_DIR`). `secret_status` also lets an admin probe which `SUPPLIER_*` variables exist. Impact is bounded because targets must be in the env allow-list.
- **Fix:** require secret names bound to the supplier (`SUPPLIER_<ID>_...`, id upper-cased) and reject the reserved config names; optionally per-supplier host lists.

### L2 (Low) Price-alert decisions record no admin actor
- **Where:** #48 `price-alerts/[id]/route.ts:20`, `orchestrator/ports.ts:184-187`; #49 `cost.ts:463` expects `actor`.
- **Scenario:** audit trail shows no or a fixed `acknowledged_by`, so a cost acceptance cannot be traced to a user.
- **Fix:** pass `req.auth_context.actor_id` through the port.

### L3 (Low) Manual sync runs inside the HTTP request
- **Where:** #48 `api/admin/ac/suppliers/[id]/sync/route.ts:22-31`, `run.ts:115` (30 min budget), `validate/route.ts` (60 s).
- **Scenario:** each request can hold a server worker for up to 30 min with a 6 MB body; with the 60/min limit an admin token can tie up the API process. Client timeouts cut the response while the run continues.
- **Fix:** answer 202 with the run id and run it in the worker (or document the limit and lower the budget for manual runs).

### L4 (Low) Localhost test exception is controlled by env only
- **Where:** #50 `http/client.ts:88-92,117-124`, `schema.ts:46-51`.
- **Scenario:** if `NODE_ENV=test` and `SUPPLIER_TEST_ALLOW_LOCALHOST=1` ever reach a deployed env, `http://127.0.0.1:<any port>` becomes reachable (local Redis, Postgres admin, Medusa itself).
- **Fix:** refuse to start (or log an error and ignore the flag) when the flag is set outside the test runner, e.g. check in `medusa-config.ts`.

### L5 (Low) `link` pagination stores the supplier's full next URL in checkpoints and run reports
- **Where:** #50 `connectors/rest-api.ts:282-308,346`; #48 `run.ts:562-570` stores checkpoints, the admin API returns runs.
- **Scenario:** suppliers often put signed tokens in next links; they end up in the DB and admin responses.
- **Fix:** reject or strip next links whose query has credential-like names (reuse `CREDENTIAL_PARAM` from schema.ts), or store only path + non-sensitive params.

### L6 (Low) Supplier rate limit is per process
- **Where:** #50 `http/rate-limit.ts:85-105`.
- **Scenario:** a manual catalogue run in the server and a scheduled stock run in the worker for the same supplier each get a full bucket: up to 2x the configured rate.
- **Fix:** document it, or move the bucket to Redis later.

### Wiring notes (not security, fix when wiring)
- W1: #50 `SupplierModuleService.secretStatus` is `async`; #48's port and `publicSupplier` expect a plain object, so `secrets` would serialise as `{}`.
- W2: #49 `acknowledgeAlert` throws `SyncError` (`alert_not_found`, `alert_not_open`); #48's route expects `null` and `sendError` rethrows other errors, so these become 500 instead of 404/409.

## Checked and fine
- **SSRF (#50):** https and port 443 only; exact host allow-list from env (`SUPPLIER_API_HOSTS`/`SUPPLIER_FEED_HOSTS`), never from admin input; every DNS answer checked, a mixed answer rejected, connection pinned to the checked address (no rebinding); IPv4 special ranges incl. 169.254/16 and 100.64/10; IPv6 only 2000::/3 minus 6to4/Teredo/doc, so loopback, ULA, link-local, IPv4-mapped and NAT64 are blocked; redirects same scheme+host+port, at most 3, re-checked; `agent: false`, no proxy; REST endpoint paths and next links stay on the base origin.
- **Size, parsing, timeouts (#50):** streamed size cap (5 MB feeds, 10 MB API), Content-Length pre-check, compression refused, strict UTF-8, JSON depth checked before `JSON.parse`, prototype-safe path reading, CSV 50,000 rows, 100 variants, 20 images, 20,000-char text cap; connect 5 s, total 30 s (max 120 s); retries only for retryable codes, full-jitter backoff, Retry-After capped at 300 s; release is idempotent.
- **Secrets (#50, #48):** config holds `*_ref` names only; credential-like URL query params and credential-looking `external_account_ref` rejected; secrets resolved at call time, CR/LF rejected; forbidden headers (host, cookie, proxy-authorization...) blocked; logs carry host, status, codes and counts only; errors and the validate answer carry codes, never URLs, headers or bodies; quarantine messages carry field paths, not values.
- **Feed files (#50):** `SUPPLIER_FEED_DIR` only, `..` rejected, realpath re-check and `O_NOFOLLOW`.
- **Admin API (#48):** everything under `/admin/ac/suppliers`; integration test covers 401 without auth and with a publishable key and 404 under `/store`; strict zod bodies; registry writes strict at every level, status/health/sync times not editable; shared limiter `supplier_admin_ip` fails closed; upload body 6 MB on the sync route only.
- **Stock/cost (#49):** observations re-validated (identifier pattern, integer quantity 0..1,000,000, BigInt money, far-future timestamps rejected); writes only to variants whose product external id starts with `<supplier>:` (seed/admin/other suppliers' products refused); inventory changed only through Medusa workflows; selling prices never written; offer, history and alert written in one transaction.
- **CSV formula injection:** no CSV output in these PRs (research export and CLI write JSON): not applicable.
- **Remote images:** kept as strings, never downloaded.
- **Untrusted content:** RAW stage keeps text as data; HTML stripping is #46 (separate review).

## Not done
No tests or CI checked in this pass; #46 and the merged result still to review; fixes to be re-reviewed.

## Re-review 1 (2026-12-01, 04:05 to 09:00 UTC)

| PR | Head | Result |
|---|---|---|
| #48 | 462490b (now 2eef897, a merge of main only) | **No Medium left.** M1 fixed in code: a per-run context via `ports.connectorContext` with `AbortSignal.any(budget, lease)`. It takes effect only when the wiring registers `connectorContext` = #50 `createConnectorContext`, so that is a condition of the wiring PR. M2 closed: 60 s lease heartbeat, `lease.check()` before every apply, a closed row is never overwritten. L2 closed (user actor required, 403 for API keys). L3 closed (202 + background run). L5 closed (no URL cursor with a query is persisted). |
| #50 | d460209 (merged as 7486fc8) | **No Medium.** L1 closed: `SUPPLIER_<ID>__<NAME>` refs enforced in both schema and resolver, reserved config names refused, ids with `--` or a trailing `-` refused (prefixes cannot collide), per-supplier host scope plus the env allow-list. L4 and L5 closed. |
| #49 | d479882 | **High (regression of the M3 fix), see H1.** |
| #54 | 8310f91 | **One Medium (M4).** |

### H1 (High) #49 head drops the transaction context: price-alert decisions and cost runs with alerts hang
- **Where:** `apps/backend/src/modules/supplier-offer/service.ts:125,128` (commitOfferChanges_: `createSupplierCostHistories`, `createSupplierPriceAlerts`) and `:186,189` (acknowledgeAlertAtomic_: `createSupplierCostHistories`, `updateSupplierPriceAlerts`), all called without `sharedContext`. Introduced by d479882 ("lint-clean row locks"); 5d1c5cd still passed it.
- **Scenario:** these writes run in a new transaction, outside the one that holds the `FOR UPDATE` row locks. The alert update then waits on the lock its own request holds, and the request hangs until a lock or statement timeout, holding two pool connections. Rows written outside the transaction also escape the rollback, so M3's atomicity is lost.
- **Evidence:** CI `backend-integration` on d479882 failed: "a cost run stores supplier cost..." and "price-alert decisions are atomic on the real database (M3)" both hit the 180 s timeout (2 failed, 65 passed).
- **Fix:** pass `sharedContext` on all four calls again, as in 5d1c5cd. The 5d1c5cd design (row locks, expect check, retry on `cost_changed`) closes M3.

### M4 (Medium) #54 supplier catalogue sources share the operator feed source namespace
- **Where:** #54 `apps/backend/src/lib/supplier/mapping/sync.ts:228` (`source: { id: supplierId }`); `SUPPLIER_ID` and catalogue-import `SOURCE_ID` are the same pattern; ownership is `product.external_id = "<source>:…"` (catalogue-import.md section 3); #49 `stock.ts` treats every `<supplier>:` product as the supplier's.
- **Scenario:** an operator registers supplier `demo-supplier` (the documented demo feed source id) or any id an operator feed already uses. Supplier catalogue, stock and cost runs then manage those operator products. In the other direction, an admin catalogue-import feed with `source.id` equal to a supplier id updates supplier products under the operator profile: it sets selling prices and stock, publishes, and replaces images. That bypasses the supplier rules "never publish, never a selling price" and mixes provenance. Admin-only, so not privilege escalation, but it breaks the ownership boundary the brief asks to protect.
- **Fix:** give supplier sources their own namespace (e.g. source id `sup-<supplier>`, and #49's ownership prefix to match), or refuse collisions both ways: the registry refuses an id already used as a catalogue-import source, and the catalogue-import route refuses a `source.id` that is a registered supplier. Add a test for each direction.

### #54: checked and fine
`profile: "supplier"` cannot be set from the admin route or CLI (strict body). Supplier runs never publish (`publish` is forced false and a feed `status` is refused). No selling price or stock is ever emitted (`prices: []`; a new variant gets level 0). Missing images and category are left unmanaged rather than cleared. Images still pass the catalogue `CATALOGUE_IMAGE_HOSTS` check and are stored as URLs, never downloaded. Text goes through #46's normalisers and the importer's control-character check; it is stored as data and never executed. Provenance records `source_path: "unreported"` instead of inventing an origin. Variant ids that move between products are quarantined. Seed and admin products stay protected by the importer's ownership key.

### Low and nits from re-review 1
- #48: the fallback to the shared `ports.http` when `connectorContext` is not wired should throw `pipeline_not_wired` instead of running (Low). The apply phase itself is not abortable when a lease is lost; the run row is protected, but writes may continue for one apply (Low, accepted design). Nit: the new `sendError` branch maps any error with status 400-409, and a `ConnectorError` carries the supplier's HTTP status, so a supplier 401/403 could surface as our 401/403: restrict it to the offer module's `SyncError`.

## Re-review 2 (2026-12-01 09:10 UTC): M4 on #54 at e0cbba3
**M4 closed on #54.** Supplier catalogue sources are `sup-<supplier id>`, derived in code (`supplierSourceId`, mapping/sync.ts), never from feed input. `validateFeed` refuses an operator feed whose `source.id` starts with `sup-`, and a supplier-profile run whose id does not; it is checked before any plan, for JSON and CSV alike. There are unit and integration tests for both directions. Contract v1.3 (#56, 4243a80).
- Still depends on #49: its ownership prefix must become `sup-<supplier>:` (pending from AG-004-05, together with the H1 fix).
- Low (functional): `SUPPLIER_ID` allows 40 characters but `SOURCE_ID` allows 40 in total, so a supplier id of 37 or more characters gives an invalid `sup-` source and every catalogue run of it fails. Cap supplier ids at 36 in the registry schema, or check it at create.
- CI on e0cbba3 was still running at the time of this check.

## Re-review 3 (2026-12-01 09:15 UTC): #49 at 95de668
- **H1 closed in code** (6735a21): `sharedContext` is passed again on all writes in `commitOfferChanges_` and `acknowledgeAlertAtomic_` (service.ts:122-138, 190-200), and a forced-failure rollback test was added. With this, the 5d1c5cd design (row locks, expect check, retry on `cost_changed`) closes **M3**. Evidence pending: `backend-integration` and `e2e` on 95de668 were still running at this check, so the real-database M3 test result is not yet confirmed.
- **M4 dependency closed:** `ownedBySupplier` (ports.ts:286) accepts only `sup-<supplier>:` products, in stock (stock.ts:368,425) and cost (cost.ts:280), before any write. Operator `<id>:` products, seed and admin products are refused as `not_owned`, with tests.
- Nit: `SUPPLIER_SOURCE_PREFIX`/`supplierSourceId` now exist in both #49 (sync/ports.ts) and #54 (catalogue-import validate.ts, mapping/to-feed.ts). Keep one definition after both merge.
- The 36-character supplier id cap Low is covered by #55 (bc607c3), per the programme lead; not re-checked here.

**Open security items for acceptance:** none at Critical, High or Medium, provided the #49 integration CI on 95de668 is green. Still to do: review the wiring PR (it must register `connectorContext` = `createConnectorContext`, M1) and the merged result.

## SEC-02 final review: wiring PR #60 at fd314cd (2026-12-01 19:05 UTC)
CI on fd314cd: all 8 checks green.

- **M1 closed.** `buildPipelinePorts` (orchestrator/wiring.ts:427-470) registers `connectorContext: (input) => createConnectorContext(input)`. Every run (run.ts:667) and every connection check (run.ts:1027) builds its context through it: supplier-bound secret resolver, the supplier's own rate limiter and host scope, and the run's `AbortSignal.any(budget, lease)`. The shared `http` and `resolveSecret` ports and the shared-client fallback are gone; unwired, `connectorContext` throws `pipeline_not_wired`.
- **Secret resolver reach:** the only production caller of `createSecretResolver` is `connectors/context.ts:23`, always with `input.supplier.id`; `ctx.resolveSecret` is used only by `connectors/auth.ts`. The supplier comes from the registry, never from request input. Residual Low: `createSecretResolver(env, supplierId?)` still accepts no supplier id (unbound, any `SUPPLIER_*` name) and is re-exported from `connectors/index.ts:85`. Make `supplierId` required so an unbound resolver cannot be built by future code.
- Ports: a container registration under `supplierPipelinePorts` still overrides the real ports (test seam); nothing in `src` registers it.

**Result for the merged PROMPT-004 pipeline (with #48, #49, #50, #54, #55 and #60): no Critical, High or Medium open.** Open Lows: unbound `createSecretResolver` signature, the apply phase is not abortable on lease loss, the per-process rate limiter (L6), and the `sendError` status mapping nit from re-review 1 (if not yet restricted).
