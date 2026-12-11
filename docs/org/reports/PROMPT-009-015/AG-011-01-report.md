# Completion report: AG-011-01

Status: authoritative
Owner: CEO

Agent-reported; nothing here is verified until the lead's independent review and security review.

1. **Assignment:** [AG-011-01 brief](briefs/AG-011-01-brief.md): runtime governance (policy, autonomy, approvals, budgets, pauses) implementing `GovernancePort`, against [commerce-operations.md](../../../architecture/commerce-operations.md) v1.2.1 sections 1-3, 6.1-6.6 and 11, decision D-040.

2. **Work completed:**
   - `src/lib/governance/`: frozen catalogue (6.6, 15 actions plus the `governance.*` family), canonical JSON and `paramsHash` (6.3), pure `evaluate()` in the 6.2 order (steps 0-7 pure; 8 and 9 performed by the service), `checkApproval`, `effectiveSetting` (most specific scope, then latest, then id) and pause scope mapping (6.5).
   - `src/modules/governance/` (module key `governance` = `GOVERNANCE_PORT_KEY`): service implements `GovernancePort` (`authorize`, `confirm`, `isPaused`) plus admin operations. `authorize` holds a per-key advisory lock, returns a stored allow for a repeated key, evaluates, then in one transaction reserves budget (accounts `FOR UPDATE` in id order, store and global together) and consumes the approval by conditional update, and stores the allow. Deny and require_approval are not stored (6.1). require_approval opens (or reuses) a pending `action_approval`.
   - Admin routes under `/admin/ac/governance`: `GET catalogue`, `POST evaluate` (dry run), `GET approvals`, `GET approvals/:id`, `POST approvals/:id/decide`, `POST approvals/:id/cancel`, `GET|POST budgets`, `GET budgets/:id`, `GET reservations`, `POST reservations/:id/resolve`, `GET|POST autonomy`, `GET|POST pauses`, `POST pauses/lift`. Every POST needs a signed-in admin user that still exists (API keys and deleted users 403). `store_id` query/body scopes reads and decisions (`global` = store null; another store's record is 404).
   - Wiring commit (final commit): module entry in `medusa-config.ts`, rate-limit matcher in `middlewares.ts`.

3. **Files created:** `apps/backend/src/lib/governance/{errors,canonical,catalogue,policy}.ts` and `__tests__/{canonical,policy}.unit.spec.ts`; `apps/backend/src/modules/governance/{index,service,rules}.ts`, `models/` (7 models), `migrations/Migration20261211175023.ts` and `.snapshot-governance.json`, `__tests__/{governance.spec,rules.unit.spec}.ts`; `apps/backend/src/api/admin/ac/governance/**` (shared.ts and 13 route files); `apps/backend/integration-tests/http/governance.spec.ts`; this report.

4. **Files modified:** wiring commit only: `apps/backend/medusa-config.ts` (one module entry at the end), `apps/backend/src/api/middlewares.ts` (one import, one matcher `GET|POST /admin/ac/governance/*` with `governanceAdminRateLimit`, env `GOVERNANCE_ADMIN_RATE_LIMIT`, default 60).

5. **Important decisions and contract interpretations (for the lead):**
   - **Container binding:** no loader needed. The module is registered under `governance`, its main service implements `GovernancePort`, so `resolveGovernance(container)` returns it; the HTTP spec proves `resolveGovernance(container) === container.resolve("governance")` and that it is not `DenyAllGovernance`.
   - **Extra model `authorization_decision`** (not in the brief's list): stores each allow under its idempotency key (request hash, reasons, level, setting, approval, reservation ids, policy version; no params, no personal data). Needed for "a repeat call with the same key returns that allow". A different request under a used key is denied `idempotency_conflict`.
   - **No `budget` table**: the brief still names `budget`, but contract v1.1+ replaced it with `budget_account` + `budget_limit`; I built those.
   - **Budget account uniqueness:** `account_key` (canonical JSON of category, mode, store_id, period, period_start, currency) has a unique index, and the migration also adds the literal `NULLS NOT DISTINCT` unique index on the tuple (Postgres 15+, tested).
   - **Applicable accounts:** for each scope (store, global) and period type, the account with the latest `period_start <= now` in the request currency and mode. Day and month windows start at the current UTC day or month (not before `period_start`); total starts at `period_start`.
   - **Seeds (migration):** real `ai` 0 EUR (decision_ref D-014) and one `simulation` account per category at 1,000,000 EUR minor units, all global, period total. Setting a real `ai` limit above 0 needs a `decision_ref`.
   - **Money columns** use `model.bigNumber()` (numeric plus `raw_` json); arithmetic in BigInt.
   - **`confirm` and `budget_overrun`:** the port's `confirm` returns void. `confirmDetailed` returns `{budget_overrun: [{account_id, reservation_id}]}` when a confirmed amount above the reservation puts the account over its limit. The module cannot reach `ops_exception`, so the integration step that calls confirm should call `confirmDetailed` and open the exception through `ExceptionPort` (kind `budget_overrun`). Not wired here.
   - **Confirm transitions:** reserved → confirmed/committed/released/uncertain; committed → confirmed or released; a repeat of the same outcome is a no-op; anything else on confirmed, released or uncertain is 409 `confirm_conflict`. `resolveReservation` (admin) settles committed or uncertain to confirmed or released.
   - **Approvals:** bound by `params_hash` and additionally by `action`, `store_id` and stored `effect_mode`, so an approval for a simulation never authorises a live action. Pending approvals for the same hash are reused. Default expiry 24 h, max 7 days. Requester or admin may cancel. An invalid, consumed, expired or mismatched approval denies with its reason (`approval_consumed`, `approval_params_mismatch`, `approval_expired`, `approval_pending`, ...). A budget failure does not consume the approval.
   - **Level 4/5 limit:** only enforced when the effective setting has `max_amount_minor` (amount above it, missing or in another currency → require_approval; a valid approval continues, v1.2.1). Without a limit the budget is the only cap.
   - **Pauses:** `supplier_orders` with a target pauses that supplier only (the "supplier" pause of 6.2); without a target all supplier orders. `store`/`agent` need a target, `action_category` needs read/controlled/restricted, other domain scopes take none. `reason` is a code, never free text. Over HTTP pausing is an admin-user decision (2.1); system actors and agents pause through the service. Pause cache default 1 s (option `pause_cache_ms`, clamped to 0-5000); a local write clears it.
   - **Agents:** module option `agent_actions` (agent id → allowed actions). Default empty: every agent is denied until AG-011-02's runtime catalogue is wired.
   - **Stale data:** a missing, unparseable or more than 60 s future `data_observed_at` counts as stale for actions with `max_data_age_s`.
   - Method named `decideActionApproval` so the lifecycle approval guard test (`decideApproval` callers) stays exact.

6. **Tests performed (from `apps/backend`, Node 26.13.1, pnpm 10.28.0, local Postgres 16 and Redis):**
   - `pnpm typecheck`
   - `pnpm lint`
   - `pnpm test:unit`
   - `DB_HOST=localhost DB_USERNAME=postgres DB_PASSWORD=<local> TEST_TYPE=integration:modules NODE_OPTIONS=--experimental-vm-modules npx jest src/modules/governance` (with `--coverage` for the numbers below)
   - `DB_HOST=localhost DB_USERNAME=postgres DB_PASSWORD=<local> pnpm test:integration:http -- integration-tests/http/governance.spec.ts`
   - `npx prettier --check` on all changed files; `python3 scripts/check_docs.py`

7. **Test results (final head before this report):** typecheck clean; lint 0 errors (5 pre-existing warnings in other packages, none in governance files); unit 88 suites, 3194 tests passed; governance module 48 passed (includes 50 parallel reservations against one 1,000-unit budget: exactly 33 allowed, spent 990; 20 concurrent consumers of one approval: exactly 1 allow, 19 `approval_consumed`); HTTP 17 passed. Coverage: `src/lib/governance` lines 100 %, branches 99.5 % (unit run); `src/modules/governance` lines 98 %, branches 80 % (module run; `service.ts` lines 97.4 %, branches 76 %: uncovered branches are mostly optional filters and defensive fallbacks); `rules.ts` lines 100 %, branches 95.9 % (unit run).

8. **Known defects:** none known. Service branch coverage is below the 95 % target for money code.

9. **Remaining work:** wire governance into callers (lead, integration); open `budget_overrun` exceptions from `confirmDetailed` at the call sites; wire AG-011-02's agent catalogue into `agent_actions`; an expiry job for `expireApprovals` (reads already show expired); `.env.example` entries `AC_ENVIRONMENT` and `GOVERNANCE_ADMIN_RATE_LIMIT` (CEO-owned file).

10. **Risks / threat note:**
    - *Replay:* allows are stored per key and returned unchanged; an approval is consumed once by conditional update under its row lock, and any other key gets `approval_consumed`; reservations are unique per (account, key).
    - *Race:* budget reserve and limit changes lock the account rows in id order; the 50-way test proves the limit. Approval consumption is serialised by `FOR UPDATE` on the approval plus the conditional update; the 20-way test proves one winner.
    - *Privilege escalation by agents:* agents are denied every action not in their catalogue entry (default: none) and every `governance.*`; service decision methods refuse non-admin actors; routes need a signed-in admin user that still exists (API keys 403, tested); autonomy level >= 3 for outside effects needs an owner `decision_ref`, and live outside effects additionally need `AC_ENVIRONMENT=production` (unknown values count as production, which only matters together with a decision_ref).
    - *Stale data:* `max_data_age_s` enforced; unknown age is stale.
    - *Cache bypass:* the pause cache is at most 5 s and cleared on local writes; another instance sees a pause within the cache window (tested with 1 s). An in-flight action is not recalled (6.5).
    - *Caller honesty:* `effect_mode` comes from the calling code; a caller that labels a live connector `simulation` would reserve against simulation budgets. Callers must take it from the connector's `kind`; the review should check every call site at integration.

11. **Dependencies:** contract v1.2.1 (`src/lib/ops/governance-port.ts` frozen types, `acEnvironment`, `resolveGovernance`). No new packages.

12. **Confidence and limitations:** high for the policy order, approval binding and the two concurrency properties (real Postgres tests). Tests ran in one cloud session; CI has not run on this branch (no PR, as instructed). Nothing simulated is presented as live; no external service was called.

13. **Recommended next steps:** independent Opus review plus security review of `service.ts` (authorize transaction, reserve, confirm) and the routes; then integration wiring by the lead.

14. **Git:** branch `task/AG-011-01-governance`, based on phase zero `cf97c35`, merged up to phase zero `b4fa880` (contract v1.2.1); the wiring commit `chore(AG-011-01): wiring for integration` is the final commit. No migration other than `Migration20261211175023` (governance only).

## Review fixes (security review of e4e2be5: accept with fixes)
- **M1** `budget_overrun` reaches an exception path: `confirm` keeps the port signature; the reservation gets `overrun_at`, and after commit the module emits `ac.governance.budget_overrun` (AcEvent, checked by `assertEventSafe`; entity account_id/reservation_id, payload currency/limit_minor/spent_minor, idempotency_key `overrun:<reservation_id>`, correlation_id = the authorization key). A subscriber in the app container opens the exception (not part of this package). A lost event is recoverable: `GET /reservations?overrun=true`.
- **M2** a live financial action at level 4/5 whose setting has no `max_amount_minor` needs an approval (`no_autonomy_limit`). Simulated actions stay capped by their fixed simulation budget only (so AG-009-01's simulated submissions keep working at the default level); flag this if you want it stricter.
- **M3** `action_approval.params_view`: canonical (sorted) params with every key or string value that `assertEventSafe` rejects replaced by `[redacted]`; returned as `params` on approval reads. The hash still binds the full params. Key order in the response is Postgres jsonb order.
- **M4** trust boundary written into the service JSDoc: the `actor` argument is trusted; only the runtime builds it (routes from `requireUser`, jobs/steps their own system id). `setAutonomy`, `setBudgetLimit`, `liftPause`, `decideActionApproval`, `cancelApproval`, `resolveReservation` must never be exposed as agent tools; agents only reach `authorize`, `requestApproval` and `setPause`.
- **L5** from `committed`, confirm allows only `confirmed` (with amount) or `uncertain`; `failed` is 409, release only by admin resolve.
- **L6** `resolveReservation` settles all reservations of the same idempotency key (store and global twins) in one transaction, accounts locked in id order, optional store scope (another store's is 404). Returns the list; the route answers `{reservations}`.
- **L7** an admin may cancel an approved, unconsumed approval (`cancelled_by_admin`); a consumed one is 409.
- **L8** a malformed actor in `authorize` is `deny invalid_request`, never a 400.
- **L9** no code change (callers put supplier_id and market in params per the contract update).
- **L11** a new `real` account with limit > 0 needs a `decision_ref` (`decision_ref_required`, 400); a new real account with a later `period_start` than an existing one of the same category, currency, period and store logs a warning (it supersedes the earlier one from then on).
- Migration regenerated in place (unmerged): `Migration20261211175023` replaces `Migration20261211164745`, with the same seeds and tuple index.
- Re-run after the fixes: typecheck clean; lint 0 errors; unit 88 suites / 3195 passed; governance module 55 passed; HTTP governance.spec 17 passed; prettier clean. Coverage: `src/lib/governance` lines 100 %, branches 99.5 %; `src/modules/governance` lines 98 %, branches 81 % (`service.ts` branches 78 %).
- The fix commits come after the wiring commit, which is unchanged (no history rewrite on a pushed branch).

## Re-review fixes (security re-review of bfe634a)
- Snapshot `.snapshot-governance.json` prettier-formatted; `pnpm format:check` passes for the whole repo.
- Raising an existing real budget limit now needs a `decision_ref` too (`decision_ref_required`); lowering or keeping it does not. Tested.
- The `budget_overrun` emit is wrapped in try/catch with a warning log (tested with a failing bus: the overrun stays on the reservation). JSDoc on `confirm`: never call it inside an outer transaction; `overrun_at` is the recovery path.
- Re-run: typecheck clean; lint 0 errors; unit 88 suites / 3195 passed; governance module 56 passed; HTTP governance.spec 17 passed; format:check clean.

## AG-011-01b hardening (security review of wave 1, branch `task/AG-011-01b-governance-hardening`)
- **SEC-0915-01 (medium)** `decide_` refuses approve, reject and revision_requested by the admin user who requested the approval: 403 `self_approval_forbidden`; the approval stays pending and the requester may still cancel it. Module, HTTP and PoC tests (`integration-tests/http/security/security-poc.spec.ts`, copied from `task/AG-015-03b-security-review`, SEC-0915-01 changed from `it.failing` to `it`). The contract (6.3) is silent; proposed for contract v1.4.
- **SEC-0915-09 (low)** `DECISION_REF` is now the register format `D-NNN` (`/^D-[0-9]{3}$/`). It is a format check only: the service does not verify the reference against `docs/org/registers/decisions.md` or that the owner made it (documented in `rules.ts`).
- **SEC-0915-16 (info)** approval `evidence` is redacted with `redactParams` before it is stored and again when read; `redactParams` now also replaces key text that looks like an e-mail address or phone number (`[redacted]_<n>`).
- **SEC-0915-04 (governance part)** `authorize` denies `invalid_request` when `market` is not lower case `xx` or `xx-yy`. The PoC's SEC-0915-03 request shape now uses `market: "nl"` like `flows.ts` on main.
- Gates: format:check clean; typecheck clean; lint 0 errors (5 old warnings); unit 119 suites / 4121 passed; governance module 58 passed; HTTP governance.spec 18 passed, security-poc.spec 9 passed, supplier-orders-governance.spec 4 passed; check_docs OK.

## Change log
- 2026-12-11 AG-011-01: created.
- 2026-12-11 AG-011-01: review fixes M1-M4, L5-L8, L11.
- 2026-12-11 AG-011-01: re-review fixes (snapshot format, decision_ref on raising a real limit, emit failure handling).
- 2026-12-11 AG-011-01b: hardening SEC-0915-01, -09, -16 and the governance part of -04.
