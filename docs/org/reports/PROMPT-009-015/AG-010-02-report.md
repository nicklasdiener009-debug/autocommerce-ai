# Completion report — AG-010-02 (support intake, analytics, privacy requests)

Status: agent-reported; fixes for review IR-W2-01 applied, awaiting the lead's re-check
Owner: CEO

1. **Assignment:** [AG-010-02 brief](briefs/AG-010-02-brief.md) under the [common rules](briefs/AG-0915-00-common-rules.md) and the [wave 2 addendum](briefs/AG-0915-W2-common-addendum.md); contract [commerce-operations.md](../../../architecture/commerce-operations.md) v1.2.1, sections 1-3, 2.4, 5.1-5.5 and 11. Branch `task/AG-010-02-support-intake` from `claude/prompt-009-015-wave-1` at `c39b4e8`. Checklist row P010-10.

2. **Work completed:**
   - **Store route `POST /store/ac/support/contact`** (no account, D-016). The publishable key's single sales channel is the store (400 `store_scope_required` for a key with none or several). Every call counts against a per-IP limit before anything else (`SUPPORT_CONTACT_IP_RATE_LIMIT`, default 10 per `SUPPORT_CONTACT_WINDOW_SECONDS`, default 600); valid bodies also count against a per-address limit keyed by the address HMAC (`SUPPORT_CONTACT_EMAIL_RATE_LIMIT`, default 3). Both fail closed, 429 with Retry-After. JSON body limit 16 kb (413), strict zod body: `topic` (question or privacy_request), `privacy_kind`, `email`, `language` nl/de/en, `market?`, `message` up to 5000 characters, optional `order_ref` + `token`, and the honeypot `website`. A filled honeypot gets the normal answer and creates nothing. The answer is always 202 `{status: "received"}`, whether an order, token or address exists and whether the acknowledgement went out. Logs carry ids and codes only.
   - **Intake flow** (`src/lib/support-intake/intake.ts`, app container): creates the case through the support service (`createCase`, channel `contact_form`, the message as the inbound message), stores the reply address in the new `privacy_request` module, verifies an optional order reference and token through `order_access.resolveAccess` with `verifyOrderAccess` from `src/lib/support/identity` (an order of another store never verifies) and records the result with `support.recordIdentity`, opens a privacy request when asked for, then the acknowledgement.
   - **Acknowledgement** (`ack.ts`, `templates.ts`): texts in nl-NL, de-DE and en, HTML-escaped, with the environment label and the support-contact placeholder of the existing mail options. They never repeat the customer's text, and never contain order data, promises or delivery dates. Sending is governance action `customer_message.send`: `authorize` (actor `system:support_intake`, resource `intake_contact`, key `support_ack:<contact_id>`, params without personal data), the send only on `allow`, then `confirm` succeeded or failed. Without a transport nothing is authorised or sent. The only transport is the in-process test transport (`SUPPORT_ACK_TRANSPORT=test`, refused outside `NODE_ENV=test`, `effect_mode: "simulation"`). The outcome is stored once on the contact (`ack_status`, `ack_reason`). With the governance module bound (level 0) the HTTP spec shows `not_sent / governance_denied`.
   - **Analytics** (`src/lib/support/analytics.ts`, new file): pure `computeSupportAnalytics` plus `loadSupportAnalytics(support, store, window)`, which pages `listCases` and reads `getCase` up to 500 cases. Output: cases total, volume by category (null = `unclassified`) and language, time to first response (median and p90 seconds, case creation to the first admin-approved draft, because sending is not live), escalation rate and draft approval rate in basis points (`divRoundHalfUp`). Every value is labelled (contract 2.5): `actual`, `incomplete` when capped, `pending` when nothing to measure yet, `unknown` for an empty window. There are no ids, text or addresses in the output (property-tested).
   - **Module `privacy_request`** (`intake_contact`, `privacy_request`, `privacy_request_event`): store-scoped methods only, generated CRUD writers and unscoped readers throw, row locks for every decision, and the history is append-only (a DB trigger refuses UPDATE and DELETE). Lifecycle `received → verified → in_progress → completed`, `rejected` from any open state, due date receipt + 30 days, `overdue` flag. Verification only through a recorded order-token check, locked after 3 failures. Export (in progress only) lists the requester's contacts in this store (same address hash), stamps `export_generated_at` and logs a count-only event. `export_provided` needs an export, `contact_data_erased` nulls address and hash on every contact of the requester in the store, `corrected` replaces them, and every completion stores the retention note (orders, payments, refunds and invoices are never deleted automatically).
   - **Admin routes `/admin/ac/privacy-requests`**: `GET` list (`status`, `kind`, `overdue`, paging; earliest due first), `POST` (records a request that arrived by e-mail or letter, which opens a support case with channel `email`), `GET /:id`, `POST /:id/verify {order_ref, token}`, plus the decision routes `/:id/start`, `/:id/export`, `/:id/complete {resolution, corrected_email?}` and `/:id/reject {reason}`, which need a signed-in admin user (API keys 403, tested). The store scope comes from `x-ac-store-id` (the support API's `storeScope`). Export returns the contacts, the customer's inbound messages in the linked cases, and for a verified order its id plus the Medusa field names that hold personal data. It is never stored or sent.

3. **Files created:** `apps/backend/src/lib/support-intake/{ack,email,intake,limits,schema,templates}.ts` and `__tests__/intake.unit.spec.ts`; `src/lib/support/analytics.ts` and `src/lib/support/__tests__/analytics.unit.spec.ts`; `src/modules/privacy-request/{index,rules,service}.ts`, `models/` (3), `migrations/Migration20261211182507.ts` with its snapshot, `__tests__/{rules.unit.spec,storage.spec}.ts`; `src/api/store/ac/support/{shared.ts,contact/route.ts,__tests__/contact-route.unit.spec.ts}`; `src/api/admin/ac/privacy-requests/` (shared.ts and 7 route files); `integration-tests/http/support-intake.spec.ts`; this report.

4. **Files modified (final wiring commit only):** `apps/backend/medusa-config.ts` (one module entry at the end: `./src/modules/privacy-request`), `apps/backend/src/api/middlewares.ts` (imports of `PRIVACY_REQUESTS_PATH`, `privacyAdminRateLimit`, `CONTACT_BODY_LIMIT`, `SUPPORT_CONTACT_PATH`; three matchers at the end of `routes`: privacy path and `/*` with the limiter for GET and POST, and the contact path for POST with `bodyParser.sizeLimit`).

5. **Important decisions and contract text proposed (for v1.3):**
   - **Reply addresses live in `privacy_request.intake_contact`**, not in the support case (5.1 has no address field, and I may not change the module). This keeps every personal address in one module that a privacy request can list, correct and erase. An HMAC of the normalised address (`SUPPORT_EMAIL_HASH_KEY`, required outside development and test, otherwise 503 `intake_unavailable`) is used for rate limits and matching.
   - **Proposed 5.6 text:** "Storefront intake `POST /store/ac/support/contact`: store from the publishable key, 202 `{status: received}` for every accepted, honeypot or failed-identity request, limits per IP and per address HMAC, fail closed. Privacy requests: module `privacy_request`, due 30 days after receipt, verification only by guest order token (5.2), work only on verified requests, export on request to the admin only, deletion erases intake contacts only, orders kept for legal retention."
   - **Unverified requesters** (no order token) can only be rejected (`identity_not_verified`). A second verification path (for example an e-mail confirmation link) is an owner decision and a later package.
   - **The acknowledgement for a privacy request** names the request id and the due date. For a question it names the case id.
   - **Action key:** existing `customer_message.send`, no new action needed.
   - **New env names** for `.env.example` (CEO-owned): `SUPPORT_EMAIL_HASH_KEY` (secret, at least 16 characters), `SUPPORT_CONTACT_IP_RATE_LIMIT`, `SUPPORT_CONTACT_EMAIL_RATE_LIMIT`, `SUPPORT_CONTACT_WINDOW_SECONDS`, `PRIVACY_ADMIN_RATE_LIMIT`, `SUPPORT_ACK_TRANSPORT` (test only).

6. **Tests performed (from `apps/backend`, Node 26.15.0, pnpm 10.28, Postgres 16, Redis local):**
   - `pnpm typecheck`
   - `npx eslint .`
   - `pnpm format:check` (repo root)
   - `pnpm test:unit`
   - `DB_HOST=localhost DB_USERNAME=postgres DB_PASSWORD=<local> pnpm test:integration:modules -- src/modules/privacy-request`
   - `... REDIS_URL=redis://localhost:6379 pnpm test:integration:http -- integration-tests/http/support-intake.spec.ts integration-tests/http/support.spec.ts`
   - `python3 scripts/check_docs.py`

7. **Test results:**
   - typecheck clean, and eslint 0 errors (5 warnings, all in files outside this package).
   - `format:check`: my files clean. Five AG-010-01 support files still fail it (`support.spec.ts`, `support/shared.ts`, `cases/[id]/notes/route.ts`, `knowledge/route.ts`, the support migration and its snapshot). This was already true on `c39b4e8`, and those paths are not mine.
   - Unit: 121 suites and 4107 tests passed with every coverage threshold met. 45 of the tests are this package's.
   - Module: 16/16 passed.
   - HTTP: 20/20 passed (10 new, plus the 10 of `support.spec.ts` unchanged).
   - Coverage, unit run: `src/api/store/ac/support/contact` 100 % lines and 100 % branches, `src/lib/support-intake` 100 % lines and 97.3 % branches, `analytics.ts` 98.9 % lines and 98.6 % branches.
   - Coverage, module run: `privacy-request/service.ts` 100 % lines and 77.6 % branches (the gap is the decorator default parameters `sharedContext = {}`), `rules.ts` 100 % lines and 100 % branches.
   - Coverage, HTTP run: privacy admin routes 92-100 % lines, export route 92 % lines.

8. **Known defects:** none found. The admin `POST /admin/ac/privacy-requests` creates the case, contact and request in three service calls (three modules, no shared transaction): a failure after the case leaves an orphan case.

9. **Remaining work:**
   - **(a)** An admin route for analytics belongs under `/admin/ac/support/` (owned by AG-010-01). Proposed for integration: `GET /admin/ac/support/analytics?from&to` calling `loadSupportAnalytics(support(req), store, {from, to})`.
   - **(b)** A real acknowledgement transport (mail provider template), after an owner decision and a level change for `customer_message.send`.
   - **(c)** Redaction of support messages on deletion: the support module has no redaction method. Proposed: `support.redactInbound(store_id, case_id, actor)`, owned by AG-010-01.
   - **(d)** Storefront form UI (frontend task).
   - **(e)** Native-speaker review of the nl and de texts (owner).

10. **Risks:** the contact form is public. The per-IP limit uses `TRUSTED_PROXY_HOPS` like the rest of the store API, and a wrong value there weakens it. `loadSupportAnalytics` reads one case at a time (up to 500 reads per call).

11. **Dependencies:** support service `createCase`, `recordIdentity`, `getCase`, `listCases` (AG-010-01); `order_access.resolveAccess`; governance port (AG-011-01); `mailOptionsFromEnv` (notifications, read only).

12. **Confidence and limitations:** high for storage, isolation and the no-enumeration answer (all tested over HTTP). Everything that would send is simulated: the test transport is labelled `simulation` towards governance, and nothing is sent outside tests.

13. **Recommended next steps:** lead review; add the env names to `.env.example`; take items 9 (a) and (c) into AG-010-01's next fix round; freeze 5.6.

14. **Git:** branch `task/AG-010-02-support-intake`. Feature commits `ef2436a` and `3cb17af`, this report, then the final wiring commit `chore(AG-010-02): wiring for integration`. No PR, no merge.

## Fix round after IR-W2-01 (ACCEPT WITH FIXES)
- **Merged main `4076b02`** with a merge commit, not a rebase (M2). The wiring was taken out (`a10813d`) and re-applied unchanged as the last commit.
- **HIGH-1, privacy verification bound to the address.**
  - `src/lib/support-intake/requester.ts` (`checkOrderToken`, `medusaOrderWithEmail`) checks the token through `order_access.resolveAccess`, refuses an order of another store, and returns the HMAC of the order's e-mail.
  - `privacy_request.recordVerification` verifies only when that hash equals the hash of the request's contact address. It re-reads the hash inside its own transaction.
  - A mismatch, or an order without an address, counts as an ordinary failure. Neither the answer nor the event says which part failed. Three failures still lock the request.
  - Export, deletion and correction act only on contacts with the contact's hash, which is now proven to be the order's.
  - The support case keeps the 5.2 rule (a valid token of the store), so a question still gets order facts as before.
  - I did not change `src/lib/support/identity.ts`, which is AG-010-01's path; the new reader lives in my own lib.
  - Found while testing: the contact route used to pass a constant hash function. It now hashes each address, and the HTTP test catches a regression.
  - Tests: module (mismatch, null address, bad hash; no start, export or completion follows), unit (`checkOrderToken`, `medusaOrderWithEmail`), HTTP (the contact form and the admin verify route refuse another person's address for access, deletion and correction; an export holds only the verified address's contacts). The earlier HTTP deletion test now verifies with the order's own address, written in upper case.
- **M1:** no change, by the lead's decision (header `x-ac-store-id`).
- **L1:** the `customer_message.send` authorize call carries `data_observed_at`, the intake time.
- **L2:** a trigger also refuses TRUNCATE on `privacy_request_event` (tested).
- **L3:** the admin create, verify and complete routes answer 503 `hash_key_missing` when `SUPPORT_EMAIL_HASH_KEY` is missing outside development and test (HTTP-tested).
- **L4:** when admin create fails after the case is open, the case gets an internal note and a `manual_review` escalation. If that fails too, a log line carries ids only (unit-tested).
- **Nit:** `emailHashKey` uses `acEnvironment()`.
- `src/lib/support/analytics.ts` is unchanged, as asked.
- **Gates, run once on the final code:** typecheck clean. eslint 0 errors. `format:check` clean for my files; the same AG-010-01 files fail it as before. Unit: 124 suites, 4170 tests, thresholds met. Module privacy-request: 17/17. HTTP `support-intake` plus `support`: 23/23.
- **Coverage, unit run:** `src/lib/support-intake` 100 % lines and 98.9 % branches. Contact route 100 % lines and 100 % branches.

## Change log
- 2026-12-11 AG-010-02 worker: created.
- 2026-12-11 AG-010-02 worker: fix round for IR-W2-01 (HIGH-1, M2, L1-L4).
