# Completion report — AG-010-01 (customer service core)

Status: agent-reported, awaiting the lead's independent review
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

## Change log
- 2026-12-11 AG-010-01 worker: created.
