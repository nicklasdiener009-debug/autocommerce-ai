# PROMPT-007 code review (AG-007-11)

Reviewer: independent Claude session (wrote no PROMPT-007 code), 2026-12-11. Read-only.
Scope and gates: as in security-review.md. The scope is `claude/prompt-007-wave-3` at `4f5ed04`, PROMPT-007 changes read as `git diff d3b9de3..4f5ed04`. Typecheck 0, lint 0, unit 3,381/3,381, modules 777/777, HTTP 189/189 (20 suites). No skipped tests.

## Verdict

**Passed with findings: no Critical or High code-quality defects.** The publication design is careful: the plan is pure and tested, writes are idempotent and computed from fresh reads, read-back is checked, forward-only kinds are never undone, and coded errors are used throughout. The security High (S-01) is tracked in security-review.md. The items below are Medium and Low.

## Findings

### C-01 Medium: no test covers what S-01, S-02 and S-03 need
- `store-launch.spec.ts:463` proves API keys get 403 on the person-only `/admin/ac/**` routes. Nothing proves that Medusa's own product, sales-channel and api-key routes cannot link a store. Nothing races a price write against `publish`. Nothing points the import at a store channel.
- **Fix:** one HTTP test per route listed in S-01, using both a secret key and a user; one test that pauses `publish` after `consumeApproval` (the ports allow wrapping) and runs the price route; one import test with `CATALOGUE_IMPORT_SALES_CHANNEL` set to a store channel.

### C-02 Low: `removeStaleLinks` removes every non-store channel, not only "stores without an applied publication"
- **Where:** `src/lib/launch/publish/publish.ts:197-211`. It keeps only the target store's channel and the channels of live stores. Any other channel, including the demo storefront channel that has no store profile, is unlinked on publish.
- **Contract wording:** section 7.2 (c) says "Remove the product's links to stores without an applied publication of their own".
- **Impact:** publishing a product to store A takes it off the demo storefront. That is arguably right under D-032, but the contract and the code differ, and the response's `removed_channel_ids` is the only trace.
- **Fix:** update the contract wording to "every channel that is not a live store's", or limit removal to store channels. Add a test either way.

### C-03 Low: lifecycle reconciliation only looks at the 50 newest applied events
- **Where:** `src/lib/launch/publish/recovery.ts:213-233` calls `listPublicationEvents({status:"applied"}, {limit})`, newest first.
- **Impact:** a failed 6↔7 move older than the 50 newest applied events is never repaired.
- **Fix:** keep a cursor, or select links whose lifecycle state disagrees with their live stores. Alternatively, record "lifecycle_synced" on the event and select unsynced events.

### C-04 Low: rollback restores old prices without re-checking the margin
- **Where:** `publish.ts:494-555` restores `ev.before.store.prices` after checking only that every variant has a price.
- **Impact:** if supplier costs rose since then, the restored price can be below the 20 % margin (D-032 item 1). The contract allows restoring the before state, so this is a judgement call.
- **Fix:** run `evaluateCommercial` on the restored prices and refuse (409 `rollback_below_margin`) or warn in the response. Alternatively, document it as accepted in 7.2.

### C-05 Low: the price approval cannot be used yet
- **Where:** `src/api/admin/ac/stores/[id]/prices/route.ts:26-65` always answers 409 `price_approval_required` for a linked or live product, and the docblock says "no route grants" one.
- **Impact:** the only way to change a live store price is to unpublish, write the price, build a package and get two new approvals. That works and is safe, but it should be in the stage report as a known limitation.

### C-06 Low: monitoring does not check the store's setup
- **Where:** `src/lib/monitoring/rules.ts`. It reports expired validation, missing store prices and stale stock or cost, but not `inspectStore` problems such as S-04 (a second channel on the key). Those make a live store show the general price.
- **Fix:** add a `store_misconfigured` finding per store with live products.

### C-07 Low: the switch route reads `auth_context` twice
- **Where:** `src/api/admin/ac/stores/[id]/switch/route.ts:29-36`. It calls `requireUser` (which verifies the user exists), then passes the raw `auth_context` to the service, which re-checks only `actor_type` and the id shape.
- **Fix:** pass the `PublicationActor` that `requireUser` returns (or its id), so one verified identity flows through. This also helps S-05.

### C-08 Info: lease renewal covers Medusa writes, not the approval consumption
- **Where:** `publish.ts:109-128` and `:429-434`. `consumeApproval` and the two evidence collections run on the original 120 s lease without renewal. Under a very slow validation read, the lock could lapse before consumption.
- **Impact:** the recovery job then sees a consumed approval with an event still `pending` and only acts after 5 minutes, under the lock. The `getPublicationEvent` re-check at `:440` and the renewal before the first write bound the damage. No change needed. Optionally renew once after consumption.

### C-09 Info: monitoring route has no coded error mapping
- **Where:** `src/api/admin/ac/monitoring/route.ts:33-53` has no try/catch. A store-module error becomes Medusa's generic 500 rather than `{code, message}`, unlike the other launch routes (`sendError`).

## Test quality notes
- Strong:
  - `store-launch.spec.ts:925` stops publication after each step and proves recovery finishes or undoes it;
  - `:856` proves a failed unpublish never relinks;
  - `store-pricing-processes.spec.ts` proves the per-process rule-name cache needs a restart;
  - `checkout-store-return.spec.ts:205` forges body and metadata URLs.
- `toBeDefined()` appears in `store-checkout-amount.spec.ts:277`, `checkout-store-return.spec.ts:151` and `:249`. Each is followed by concrete assertions on the same object, so none is tautological.
- `publish.unit.spec.ts` covers helpers, the lock and bindings. The orchestration (`publish`, `applyEvent`, `undoEvent`) is tested only over HTTP on real Medusa, which is appropriate here.
