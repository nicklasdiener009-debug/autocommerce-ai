# Completion report — AG-013-01

Status: agent-reported (awaiting the lead's independent review)
Owner: CEO

1. **Assignment:** [AG-013-01 brief](briefs/AG-013-01-brief.md): marketing channel adapter framework with mock adapters and a contract suite, campaign state machine with a duplicate-creation guard, pure SEO checks ([contract](../../../architecture/commerce-operations.md) sections 8.1, 8.2, 6.1, 4.3 outcome model). Checklist rows P013-01..P013-03.
2. **Work completed:**
   - `src/lib/marketing-channels/`: adapter types and capability declarations (8.1); `ChannelError` with outcomes `definitely_not_sent | maybe_sent | rejected | invalid_response`; zod schemas for every provider answer (`invalid_response` on mismatch) and every request (`invalid_request`, not sent); governance binding `assertGoverned` that refuses anything but `allow` and checks the allow was given for this call (action, idempotency key or `<key>:attempt:<n>`, resource, store, `effect_mode` vs adapter kind, amount and currency cover the budget). Defence in depth only (6.1 v1.1): the real gate is the governed call by the route, step or job.
   - Mock adapters for `google_ads`, `meta_ads`, `tiktok_ads`, `email`, `product_feed`, in memory, deterministic (injected clock), stamped `kind: "mock"`, scriptable per campaign key: `accept`, `reject`, `timeout_before_send`, `timeout_after_create`, `invalid_response`, delayed spend (`pending` until `spend_delay_s` after day end, `complete` only when the range has settled), status drift (`drift: {after_s, to}`), feed item rejection. The mock provider dedupes by idempotency key, so a repeated create never makes a second campaign.
   - Shared contract suite `__tests__/adapter-contract.ts` (`runAdapterContract`), run against all five mocks: capability declarations, `capability_unsupported` for every undeclared method, deny / require_approval / mismatched allow refused before anything is sent and with no provider state change, invalid requests, one campaign per key, one feed per key, `not_found`.
   - `states.ts`: campaign transition table, `canTransition`, `assertTransition` (`invalid_transition`), `campaignIdempotencyKey` (`camp:<id>:v<n>`), `governanceKeyForAttempt`, duplicate-creation guard `planSubmission` (never sends after an uncertain, accepted or in-flight attempt; max 3 not-sent retries; refuses a changed key), `stateAfterSubmission`, `reconcile` by key, `detectDrift` (provider running while we are paused or closed is critical).
   - `src/lib/seo/`: metadata per locale nl/de/en (presence, lengths, placeholder, all caps, keyword stuffing, description repeats title, untranslated copy, duplicate titles, completeness in bp), canonical rules and graph checks (target unknown / not indexable, chains), sitemap entries and XML (indexable self-canonical https pages only, hreflang alternates, reciprocity, 50,000 limit), JSON-LD Product built only from facts (no ratings or reviews, availability only when verified, price from minor units, GTIN check digit) and validation of untrusted JSON-LD against facts, internal and broken links over a supplied graph (redirects, chains, loops, error pages, noindex targets, orphans; external links never fetched), duplicate content by 3-word shingles with Jaccard similarity (>= 8000 bp duplicate, >= 5000 bp near duplicate, < 15 words thin and not compared, max 5,000 texts per locale), `runSeoChecks` aggregate with deterministic ordering and `SEO_FINDING_CODES` (57 codes).
3. **Files created:** `apps/backend/src/lib/marketing-channels/{errors,types,states,mock}.ts`, `.../__tests__/{adapter-contract.ts,marketing-channels.unit.spec.ts}`; `apps/backend/src/lib/seo/{types,metadata,canonical,sitemap,structured-data,links,duplicates,index}.ts`, `.../__tests__/{fixtures.ts,seo.unit.spec.ts}`; this report.
4. **Files modified:** none outside the owned folders. No module, migration, route, wiring commit, `package.json` or lockfile change.
5. **Important decisions (interpretations for the lead):**
   - `submission_pending` and `reconciliation_required` cannot go to `cancelled` (the provider may already run the campaign); 8.1 says "any non-terminal". `reconciliation_required` leaves only to `active` or `failed`. `paused → completed` is not allowed (8.1 names only `active → completed`). `definitely_not_sent` stays in `submission_pending` while a retry is left (max 3), else `failed`.
   - Governed capabilities: `create_campaign`, `update_budget`, `resume` → `campaign.activate`; `upload_feed` → `publication.publish` (no feed action in the 6.7 catalogue; please confirm or add one). `pause` and reads are not governed so pausing works as an emergency stop under `DenyAllGovernance`.
   - `findCampaign({idempotency_key})` added under the `get_status` capability for reconciliation (8.1 lists no lookup capability).
   - `seo/types.ts` added (folder owned per contract section 3; the brief's file list did not name it).
   - Currency exponents for JSON-LD prices use a local table copied from 9.1 because `src/lib/currency/` (AG-012-01) is built in parallel; switch at integration.
6. **Tests performed (from `apps/backend`, Node 26.15.0, pnpm 10.28.0):** `pnpm typecheck`; `pnpm lint`; `pnpm test:unit`. No module or HTTP integration tests apply (no module, no route).
7. **Test results:** typecheck clean. Lint: 0 errors, 5 warnings, all in pre-existing files outside this package. Unit: 87 of 87 suites, 3,232 of 3,232 tests passed. Coverage from that run: `lib/marketing-channels` 100 % lines, 100 % branches (98.1 % statements); `lib/seo` 99.34 % lines, 97.61 % branches (98.15 % statements). Target 95 % met for both.
8. **Known defects:** none known.
9. **Remaining work:** campaign storage, consent, attribution, budgets (wave 2, AG-013-02); adding coverage thresholds for both folders to `jest.config.js` is a lead-owned change.
10. **Risks:** mock behaviour is not evidence about any real provider; every result says `kind: "mock"`. Length thresholds in SEO are guidance (warnings), not search engine rules.
11. **Dependencies:** `src/lib/ops/governance-port.ts` (types only, v1.2.1). `zod` via `@medusajs/framework/zod`, `fast-check` in tests.
12. **Confidence and limitations:** high for the pure logic, which is fully unit- and property-tested. Simulated: all channel behaviour. Not tested: any live provider (none exists, none may be built).
13. **Recommended next steps:** independent review; confirm the interpretations in item 5; register coverage thresholds.
14. **Git branch and commit reference:** `task/AG-013-01-channels-seo`, head named in the lead message (based on `c3d34a9`, merged phase zero `25caec4`).

## Review fixes (lead review of 29ef5f8: accept with fixes)
- M1: `stateAfterSubmission` takes the error code; governance blocks (`governance_denied`, `approval_required`, `authorization_mismatch`) go `submission_pending → scheduled` (new transition), are recorded as `blocked_by_governance` (`attemptResultFor`), do not use up a retry, and the next attempt gets a new number and governance key.
- M2: `adminResolveReconciliation`: only an admin user, only with an evidence ref, `active` only with the provider ref, exits `reconciliation_required` when lookup failed or is unsupported.
- L3: `detectDrift` flags provider `active` while local is `draft`..`submission_pending` as critical `provider_running_before_activation`.
- L4: `updateBudget` and `resume` check governance before the campaign lookup, then check the store and amount against the found campaign.
- L5/L6: JSON-LD prices compared as exact minor units (`parsePriceToMinor`, "19.9" equals "19.90"); currency case normalised; new codes `jsonld_sku_mismatch`, `jsonld_brand_mismatch` (59 codes).
- L7 (optional): not taken; budget decreases stay governed, which is the safer default.
- Prettier applied to both folders. Gates after the fixes: typecheck clean; lint 0 errors; unit 87/87 suites, 3,240/3,240 tests; coverage marketing-channels 100 % lines, 98.69 % branches; seo 99.37 % lines, 97.81 % branches. `pnpm format:check` still fails on 5 CEO-owned files in `src/lib/ops/`, which this package may not edit.

## Re-review fixes (lead re-review of 2e8b86e)
- Budget and spend drift: `detectBudgetDrift(governed, snapshot, spend?)` returns critical `budget_mismatch` (provider budget or currency differs from the governed budget) and `spend_over_budget` (any day above the governed daily budget, or another currency), suggested state `paused`, exception kind `budget_overrun`.
- `adminResolveReconciliation` takes `current_state` and `last_reconcile` and throws `ReconciliationPreconditionError` (`reconciliation_not_undecided`) unless the campaign is in `reconciliation_required` after `lookup_failed` or `lookup_unsupported`.
- Governance blocks capped at `MAX_GOVERNANCE_BLOCKS = 10`: `planSubmission` stops with `governance_blocked`, and `stateAfterSubmission` (now `counts: {not_sent, governance_blocks}`) returns `failed`, with exception kind `governance_denied` (`GOVERNANCE_BLOCK_EXCEPTION_KIND`).
- `provider_running_before_activation` now excludes `submission_pending`: a create that succeeded but whose answer is still being processed looks the same, and the submission result or reconciliation settles it.
- Gates: typecheck clean; lint 0 errors; prettier clean on both folders; unit 87/87 suites, 3,244/3,244 tests; marketing-channels 100 % lines, 98.82 % branches; seo unchanged.

## Change log
- 2026-12-11 AG-013-01 worker: created.
- 2026-12-11 AG-013-01 worker: review fixes M1, M2, L3-L6.
- 2026-12-11 AG-013-01 worker: re-review fixes (budget drift, reconciliation precondition, governance block cap, drift exclusion).
