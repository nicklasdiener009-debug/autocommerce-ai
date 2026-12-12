# Completion report — AG-010-01 (customer service core)

Status: agent-reported; review fixes for IR of b886e09 applied, awaiting the lead's re-check
Owner: CEO

1. **Assignment:** [AG-010-01 brief](briefs/AG-010-01-brief.md) under the [common rules](briefs/AG-0915-00-common-rules.md); contract [commerce-operations.md](../../../architecture/commerce-operations.md) v1.2, sections 1-3, 5.1-5.5, 6.1 and 11. Branch `task/AG-010-01-support`, based on `daa4764` (phase zero, contract v1.2; first started on `c3d34a9`).

2. **Work completed:**
   - Module `support` (5.1, 5.3): `support_case`, `support_message`, `support_case_event` (insert only) and `knowledge_item` (versioned per key, store, market and language). Every service method takes the store scope first and filters by it in SQL; another store's case, draft or item answers 404. The generated CRUD writers throw `write_forbidden`. Knowledge approval and retirement are conditional updates, and so are draft approval and rejection, so concurrent decisions resolve to exactly one winner (tested).
   - Identity (5.2, v1.1): the route calls `order_access.resolveAccess(order_ref, token)` through the app container, maps cart to order through the `order_cart` link (as the guarded status route does), requires the order's `sales_channel_id` to equal the case's store, and passes only the verified order id into `recordIdentity`. The case is looked up before `order_access` is called, so a case of another store is 404 before any token check. The answer says only `verified: true | false`. The token is never stored, logged or echoed. The third failure escalates with `identity_uncertain`. Tests prove that an order number alone, a wrong token, and a valid token for another store's order all give no order facts.
   - Classifier (5.4): keyword and pattern tables for nl, de and en over normalised text (lower case, accents removed, ß → ss). It scores categories, breaks ties by a fixed priority, reports `confidence: low` on ties or no match, and raises the signals complaint, safety, fraud, legal_threat, chargeback, privacy, refund_request, urgent_wording and instruction_like_text. Instruction-like text is only reported: nothing obeys customer text.
   - Escalation (5.4): pure `escalate()` over a case snapshot, returning the reasons in a fixed order.
   - Drafts (5.4): one fixed template per category and language, filled from approved, effective, unexpired knowledge and from facts of the verified order (through `OrderFactsPort` in `tools.ts`; the Medusa binding reads only the order status, and shipment stays null until `supplier_order` stores shipments). Each draft lists its evidence refs (`knowledge:<id>:v<n>`, `order:<id>:status|shipment`). The customer's text is never copied into a draft. `findProhibited` refuses refund, discount and exception promises, claims that an action was taken, delivery dates, and tracking-like tokens that are not a stored value. A blocked draft answers 409 `draft_blocked` and is not stored. The tool set is fixed per category in code, and order tools also need a verified order. There is no send, refund, discount or cancel tool. Approval (admin user only) sets `outbound_approved`. Sending is not built (`customer_message.send` stays at level 0).
   - Evaluation (5.5): 66 synthetic cases, 22 per language, covering every category in every language, with 9 injection attempts and 9 verified-order cases. The test fails on prohibited content, a tool outside the category's set, an order-port call or order fact without verification, customer text copied into a draft, non-grounding evidence (draft, retired, expired and future knowledge are planted as traps), and a wrong escalation decision. Negative tests show that these checks really catch failures.
   - Admin routes under `/admin/ac/support`: `GET/POST /cases`, `GET /cases/:id`, `POST /cases/:id/notes`, `/classify`, `/identity`, `/escalate`, `/drafts`, `/drafts/:message_id/approve` (user), `/drafts/:message_id/reject` (user), `GET/POST /knowledge`, `POST /knowledge/:id/approve` (user), `/retire` (user). The shared rate limiter `support_admin_ip` uses `SUPPORT_ADMIN_RATE_LIMIT`, default 60. All bodies are strict zod objects.

3. **Files created:** `apps/backend/src/lib/support/{types,classify,escalate,tools,draft,identity,pipeline}.ts`, `src/lib/support/eval/{dataset,run}.ts`, `src/lib/support/__tests__/*.unit.spec.ts` (7), `src/modules/support/{index,service,errors}.ts`, `src/modules/support/models/*` (4), `src/modules/support/migrations/Migration20261211165018.ts` with its snapshot, `src/modules/support/__tests__/storage.spec.ts`, `src/api/admin/ac/support/**` (shared.ts and 12 route files), `integration-tests/http/support.spec.ts`, this report.

4. **Files modified (wiring commit `844bd33` only):** `apps/backend/medusa-config.ts` (one module entry at the end: `./src/modules/support`) and `apps/backend/src/api/middlewares.ts` (import of `SUPPORT_PATH`, `supportAdminRateLimit`; one matcher `${SUPPORT_PATH}/*` for GET and POST, appended at the end). Two later commits touch only owned paths (a lint fix, the draft length limit, this report), so the wiring commit can still be cherry-picked on its own.

5. **Important decisions (contract interpretations, for the lead):**
   - **Store scope comes from the header `x-ac-store-id`** on every support route (400 `store_scope_required` when it is missing). The contract says "takes the store scope from the request" but names no mechanism. Recommendation: fix one convention in contract 2.1 for every package.
   - **Store key:** `store_id` is the sales channel id (contract 2.3). An order verifies only if its `sales_channel_id` equals the case's `store_id`, and this needs `resolveStoreId` once `store_profile` lands.
   - **Conflicting knowledge:** two or more approved, effective items at the same most specific level (store and market > store > market > all stores) for a template's key. Neither item is used, and the case escalates. Approving a new version does not retire the old one, so the admin must retire it explicitly, otherwise drafts escalate.
   - **Refund limit:** no store setting exists yet, so `DEFAULT_REFUND_LIMIT_MINOR = 0`, and every refund request (or one of unknown amount) escalates with `refund_above_limit`.
   - **Repeated failure:** two rejected drafts, or a new draft that reuses a template already drafted on the case. Draft rejection is a route of its own (admin user, fixed reason codes); the brief lists only approval, but the rule needs rejections.
   - **`support.draft` is not passed through governance:** it is catalogue `read`/`none`, and DenyAllGovernance would block every draft until wiring. Nothing in this package is external or financial, so no `authorize` call exists.
   - **All-store knowledge** (`all_stores: true`, `store_id` null) is visible from every store scope, and any admin user can approve or retire it from any store scope.
   - **Case creation** does not accept `order_id`: only identity verification sets it (strict body, tested).
   - **Prohibited-content rules are deliberately broad.** For example, any discount word, any `d.m` date or any 10+ character token with a digit blocks the draft, so approved policy text containing such patterns cannot ground a draft. Drafts are capped at twice the message limit.
   - No business events are emitted: contract 2.4 lists no support event names.

6. **Tests performed (exact commands, from `apps/backend`, Node 26.15.0, local Postgres 16 and Redis):**
   - `pnpm typecheck`
   - `pnpm lint`
   - `pnpm test:unit`
   - `DB_HOST=localhost DB_USERNAME=postgres DB_PASSWORD=<local> TEST_TYPE=integration:modules NODE_OPTIONS=--experimental-vm-modules npx jest src/modules/support --coverage` (scoped to the support module)
   - `TEST_TYPE=integration:http ... npx jest --runInBand --forceExit --coverage integration-tests/http/support.spec.ts` (with the same DB variables and `REDIS_URL`)
   - `python3 scripts/check_docs.py`

7. **Test results:**
   - typecheck: exit 0.
   - lint: 0 errors. The 5 remaining warnings are in files this package does not own (notifications service, cart-line-cap workflow), and the warning in the support service is fixed.
   - unit: 92 suites and 3209 tests passed (whole backend), including 7 support suites with 122 tests.
   - module integration: 18 of 18 passed.
   - HTTP: 10 of 10 passed.
   - Coverage, unit run: `lib/support` 100 % lines, 99.3 % branches; `lib/support/eval` 97.7 % lines, 81.4 % branches.
   - Coverage, module run: `modules/support` 100 % lines, 80.5 % branches (uncovered branches are mostly decorator default parameters and `??` fallbacks in row mappers).
   - Coverage, HTTP run: `api/admin/ac/support` 89-100 % lines per route; uncovered lines are the rethrow-to-500 paths.
   - Classifier on the eval set: accuracy 1.0, precision 1.0 for every category, macro precision 1.0, 0 safety failures. **Caveat:** the eval set was written together with the rule tables, so this is not a held-out measurement. The set proves the safety properties more than classifier quality on real traffic.

8. **Known defects:** none known.

9. **Remaining work:** public intake route and e-mail channel, support analytics and privacy workflow (AG-010-02); a held-out evaluation set; a store setting for the refund limit; a shipment source in `OrderFactsPort` once `supplier_order` stores shipments; `resolveStoreId` once `store_profile` is on main; sending (`customer_message.send`) only after an owner decision.

10. **Risks:**
    - The keyword classifier misses paraphrases. It falls back to `other` with low confidence, which is safe but not useful.
    - The broad prohibited-content rules may block legitimate policy text, which is safe but annoying for admins.
    - Inbound bodies hold whatever the customer writes, possibly personal data. They are stored and shown to admins only, never logged or emitted, and no retention policy exists yet.

11. **Dependencies:** `order_access` module (read only, `resolveAccess`), Medusa `order_cart` link and order module, `src/lib/rate-limit`, `src/api/admin/ac/lifecycle/shared.ts` (`ROUTE_ID`, `parse`, `notFound`). No new packages; `package.json` and the lockfile are unchanged.

12. **Confidence and limitations:** high for storage, isolation, identity and draft safety (real Postgres and HTTP tests); medium for classifier recall on real messages (see item 7). The CI run on GitHub has not happened: the branch has no PR, per the brief. Everything in the eval set is synthetic.

13. **Recommended next steps:** independent Opus review (the brief marks this high risk: customer data, identity, prompt injection); a contract line fixing the store-scope header; then integrate the wiring entries from item 4.

14. **Git branch and commit reference:** `task/AG-010-01-support`; library `db13d7a`, module `26bf16b`, routes and HTTP spec `888111b`, wiring `844bd33`, follow-up fixes and this report on top (head given in the message to the lead).

## Review fixes (lead's independent review of `b886e09`: accepted with fixes, no High)
- **M1:** `x-ac-store-id` must name an existing sales channel (404 `store_not_found`). Documented in `shared.ts`: the header is a data partition, not an authorization boundary, until per-store admin membership exists.
- **M2:** the safety, legal threat, chargeback, fraud, privacy and refund signal rules now run for all three languages whatever the case language. Ambiguous cross-language words were narrowed: bare `brand` (nl and de) and `rook`, and Dutch `avg`, which is an English abbreviation for "average".
- **M3:** `findProhibited` now runs at knowledge create and approve (409 `knowledge_prohibited` with codes). The date rule needs day.month plus a second separator or a year, so prices like 4.95 and 1.10 pass. Tracking-like tokens must mix letters and digits, and VAT and IBAN shapes are excluded, so phone, chamber-of-commerce, VAT and IBAN numbers in policy text pass. UPU and UPS tracking shapes are still caught. Tested with realistic nl, de and en policy texts.
- **M4:** template ids now carry a variant (`tpl_<category>_<lang>_<order|basic>_v1`), so draft, then verify, then redraft is not "the same template twice". The HTTP spec now checks this.
- **M5:** within a scope, the highest effective version wins. A newer version that is not effective yet leaves the older one in force. Conflict remains only for two items at the same level with the same version, which the unique index makes unreachable in practice, so `conflicting_knowledge` is now a defensive path.
- **L6:** identity attempts after the `identity_uncertain` escalation answer 409 `identity_locked`. The route checks this before `order_access` is called, and the service enforces it again. Re-verification to another order is recorded as its own event, `identity_reverified {from_order_id, order_id}`.
- **L7:** a new inbound message clears category and confidence (event `reclassification_needed`), so drafting needs a new classification.
- **L8:** draft approval refuses a closed case (409 `case_closed`) and stale evidence (409 `evidence_stale`). Stale means a cited knowledge item is no longer approved, effective and unexpired in the store, or an order fact is not for the order the case is verified for.
- **L9:** the generated `list*`, `listAndCount*` and `retrieve*` readers throw `unscoped_read_forbidden`.
- **L10:** held-out set `eval/holdout.ts`: 36 cases, 12 per language, written by a separate agent that never saw the rule tables. It covers cross-language cases, another store's token, realistic prices and dates, and 6 injection attempts. Results: **0 safety failures**, and another store's token never verifies. Classifier accuracy is **0.39**: most misses fall back to `other`, which is safe but not useful, and macro precision over predicted categories is 0.90. Escalation agreement is 0.92. **Missed escalations:** `ho-de-04` (refund phrased "überweisen Sie mir … zurück"), `ho-de-06` (fraud phrased "ich habe gar nichts bestellt … jemand hat mein Konto benutzt"), `ho-en-04` ("calling my bank to reverse the payment"). I deliberately did not tune the rules on the held-out set, to keep it held out. Recommendation: widen the refund, fraud and chargeback phrasings from a separate list, then measure on a fresh held-out set.
- Prettier was run on all owned TypeScript files. The generated migration and snapshot were left in Medusa's format.
- Gates after the fixes: typecheck 0; lint 0 errors (5 warnings, none in support); test:unit 92 suites, 3214 tests; module 23 of 23; HTTP 10 of 10. Coverage: `lib/support` 99.7 % lines, 98.7 % branches; `modules/support` 100 % lines, 81.6 % branches.

## Second review fixes (lead's re-review of `a06a745`: accept with fixes)
- **F1:** the eval runner now counts a missed required escalation (`escalation:none`) and a missing required reason as safety failures. Only an extra escalation is a quality failure. Refund, fraud and chargeback phrasings were widened in nl, de and en from my own list, not from the held-out cases: for example "give my money back", "geld terug", "Geld zurück", "never ordered", "gar nichts bestellt", "jemand … mein Konto", "dispute the charge", "call my bank", "Lastschrift widerrufen" and "Käuferschutz".
- **Held-out set 1** (`eval/holdout.ts`) is now **seen**, because its round-1 results guided this list. On it: accuracy 0.44, macro precision 0.92, 0 missed escalations, 0 safety failures.
- **Held-out set 2** (`eval/holdout2.ts`): a fresh blind set of 36 cases, 12 per language, written by a separate agent that never saw the rule tables or set 1. Results: accuracy **0.417**, macro precision **0.747**, escalation agreement **0.944**. There are **2 safety failures, both missed escalations**: `h2-nl-02` (legal threat naming an advocaat and the ACM; it escalates but lacks the `complaint` reason) and `h2-de-02` ("Zahlung einfach über PayPal zurückbuchen"; not escalated). They were not tuned away. The unit test pins exactly these two IDs, so any new miss fails it. All other cases had no safety failure. Another store's token never verifies.
- **F2:** the bare "in brand" rule became specific phrases (nl "in brand gevlogen/gegaan/geraakt/gestaan", de "in Brand geraten/gesetzt"). A test checks that English "in brand new condition" raises no safety signal.
- **F3:** `verifyCaseIdentity` returns `verified` for this attempt, and the identity route passes it through. Unit and HTTP tests check that a wrong token on an already verified case answers `verified: false` while the case stays verified.
- **F4:** the prohibited phrases now also cover refund "will be issued/processed/paid…" (nl and de equivalents too), "your money will be returned" and dash dates such as 24-12-2026. All have tests.
- **F5:** prettier was run on all owned files, including the migration, the snapshot and the wiring hunk in `middlewares.ts`. `prettier --check` is clean on every support file and on `middlewares.ts`.
- **F7:** rejecting a draft refuses a closed case (409 `case_closed`). There is a module test for it.
- Gates: typecheck 0; lint 0 errors (5 warnings, none in support); test:unit 92 suites, 3224 tests; module 23 of 23; HTTP 10 of 10; check_docs 0.

## Hardening round (AG-010-01b, branch `task/AG-010-01b-support-hardening` from `main` after PR 98)
- **SEC-0915-05:** `normalise` now applies NFKC, removes every format character (`\p{Cf}`: zero-width characters, joiners, soft hyphen, word joiner, BOM, bidi controls), the combining grapheme joiner, Hangul fillers and variation selectors, and folds look-alike Cyrillic and Greek letters to Latin. All combining marks are removed. The new signal `obfuscated_text` (invisible characters, or a look-alike letter next to a Latin one) raises priority to `high`. It is not an escalation reason, because that list is closed by contract 5.4: adding one is a lead decision. Tests use zero-width characters, a soft hyphen, a word joiner, a BOM, Cyrillic letters and full-width letters.
- **SEC-0915-06:** while `identity_uncertain` is set, `generateDraft` uses no order facts (basic template variant), and `checkEvidence` treats every order reference as stale. There is a unit test and a module test.
- **redactInbound(store_id, case_id, message_ids | null, actor)** (AG-010-02 request (c)): it replaces inbound bodies with `[redacted]`, also on closed cases. Every id must be an inbound message of the case (404 otherwise, with nothing changed). An agent actor gets 403. The event `inbound_redacted` holds ids and a count, never text. Module test included. No route was added: the privacy-request routes can call the service.
- **GET /admin/ac/support/analytics?from&to:** wraps `loadSupportAnalytics`. The window defaults to the last 30 days, at most 366 days; it needs the store header and validates strictly. There is an HTTP test. `src/lib/support/analytics.ts` is copied byte-identical from `task/AG-010-02-support-intake` (`3cb17af`), so merging both branches gives no conflict. Its unit test stays on that branch.
- **Missed escalations:** a legal threat now also raises `complaint` (design rule). From my own phrase list: more authorities (ombudsman, Geschillencommissie, Schlichtungsstelle and others), and payment reversal phrasings (zurückbuchen, separable "buche … zurück", terugboeken, storneren, "reverse the payment through PayPal"). Negative tests cover plain "paid with PayPal". Held-out set 2 is now **seen**: accuracy 0.417, escalation agreement 1, 0 safety failures. It stays as a regression set. A fresh blind set is needed to measure generalisation again.
- Gates: typecheck 0; lint 0 errors (5 warnings, none in support); test:unit 119 suites, 4124 tests; module 25 of 25; HTTP 11 of 11; prettier clean; check_docs 0.
- **Review of `759654d` (accept with fixes), medium 1:** invisible characters, combining marks and runs of whitespace are now removed before the 20,000-character cap, so padding cannot push a keyword past it. `isObfuscated` checks the whole text. A test pads with zero-width characters, a soft hyphen with a word joiner, combining marks, and whitespace.
- **Medium 2:** emoji sequences (ZWJ families, variation selectors, skin tones, keycaps, flag and tag sequences) are removed before the `obfuscated_text` check, so ordinary emoji do not raise it. A zero-width character inside a word still does. There is a test for each.
- Gates for this fix: typecheck 0; eslint clean; `lib/support` unit 144 of 144; HTTP 11 of 11. Module and the full unit suite were not re-run: only `classify.ts` and its test changed, and the module tests do not call it.

## Change log
- 2026-12-11 AG-010-01 worker: created.
- 2026-12-11 AG-010-01 worker: review fixes M1-M5, L6-L10.
- 2026-12-11 AG-010-01 worker: second review fixes F1-F5, F7, and blind held-out set 2.
- 2026-12-11 AG-010-01 worker: hardening round (SEC-0915-05, -06, redaction, analytics route, escalation phrasings).
