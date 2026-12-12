# Completion report — AG-009-02b (finance hardening)

Status: agent-reported (not verified; the lead's review verifies)
Owner: CEO

1. **Assignment:** fix the security-review findings for the finance package (SEC-0915-07, -08, -15 in `docs/security/reviews/PROMPT-009-015-security-review.md` on `task/AG-015-03b-security-review`). Add exception kind `operating_cycle_failed`; the lead authorised the one-line addition to `src/lib/ops/exception-port.ts`.
2. **Work completed:**
   - **SEC-0915-07:** sums are BigInt end to end (`src/lib/finance/bigsum.ts`).
     - Totals: `orderTotals` never throws on stored data. A total outside the safe integer range is `null`, and its group carries `overflow: true`. The entry listing answers 200.
     - Reconciliation: `recon-v1` compares in BigInt. A discrepancy value outside the range is stored as `null` with `details.overflow = "out_of_safe_range"`.
     - Writes: a correction whose resulting net would leave the range is refused with 409 `amount_out_of_range`, not a crash.
     - No business ceiling on `amount_minor` was added, because the lead asked for BigInt sums. A ceiling (the review suggests 1e11 minor units) would be an owner or CEO choice.
   - **SEC-0915-08:** an exception with `approval_required: true` (for example `budget_overrun`, `operating_cycle_failed`) can never be dismissed: 403 `approval_required`. It can be resolved only by a signed-in admin user with a resolution note (`RESOLUTION_NOTE_CODES`: `investigated`, `fixed_upstream`, `corrected_in_ledger`, `accepted_risk`); other notes give 400 `resolution_note_required`. System and agent actors close nothing (unchanged). This is documented in `ops-exception/rules.ts`. Contract 4.6 is CEO-owned, so the lead may want to add one line there.
   - **SEC-0915-15:** admin ledger writes are stored under `admin:<store_id>:<key>`, so an admin can never take a key a system writer will use. System writers keep `<store_id>:<kind>:<source>:v1`. The ledger key limit is raised to 320 characters to fit the prefix; the body key limit stays at 180.
   - **New kind `operating_cycle_failed`:** added to `ExceptionKind` (`src/lib/ops/exception-port.ts`, one line, authorised) and to `EXCEPTION_KINDS`. A new migration, `ops-exception/migrations/Migration20261211224203.ts` (generated), widens the `kind` check constraint.
3. **Files created:**
   - `src/lib/finance/bigsum.ts`
   - `src/modules/ops-exception/migrations/Migration20261211224203.ts`
   - This report
4. **Files modified:**
   - `src/lib/finance/{totals,recon,entries,index}.ts`
   - `src/modules/ops-exception/{rules,service}.ts` and the migration snapshot
   - `src/api/admin/ac/finance/{shared.ts,entries/route.ts}`
   - `src/lib/ops/exception-port.ts` (one line)
   - Tests: `finance.unit.spec.ts`, `rules.unit.spec.ts`, `ops-exception/__tests__/storage.spec.ts`, `integration-tests/http/finance-exceptions.spec.ts`
5. **Important decisions:**
   - Overflow is shown as `null` plus a flag, not as strings, so the JSON shape stays numeric for normal values.
   - `accepted_risk` counts as a resolution note.
6. **Tests performed** (from `apps/backend`): `pnpm typecheck`, `pnpm lint`, `pnpm test:unit`, `test:integration:modules` for `finance-ledger` and `ops-exception`, the finance HTTP spec, and root `pnpm format:check`.
7. **Test results:**
   - typecheck: 0 errors.
   - lint: 0 errors; 5 warnings, none in my files.
   - unit: 119 suites, 4123 tests passed, thresholds met.
   - module integration: 49 passed.
   - HTTP spec: 9 passed. New cases: two `MAX_SAFE_INTEGER` adjustments still list with 200 and `overflow: true`; the admin key prefix; an approval-required dismiss gets 403 and a non-resolution note gets 400.
   - format:check: clean.
8. **Known defects:** none known.
   - The PoC spec on `task/AG-015-03b-security-review` pins SEC-0915-07 and -08 with `it.failing`. Once this branch merges, the -08 PoC passes, so its `it.failing` will report a failure; it should become a plain `it`. For the -07 PoC, the listing now answers 200, so that PoC also passes and needs the same change.
9. **Remaining work:** contract 4.6 wording for `approval_required` (CEO).
10. **Risks:** low. Approval-required exceptions created before this change that an operator meant to dismiss must now be resolved with a resolution note.
11. **Dependencies:** none new.
12. **Confidence and limitations:** high. The full HTTP suite was not run, only the finance spec.
13. **Recommended next steps:** lead review, then flip the two PoC tests.
14. **Git:** branch `task/AG-009-02b-finance-hardening` from `origin/main` `4076b02`; head in the lead message.

## Change log
- 2026-12-11 AG-009-02b worker: created.
