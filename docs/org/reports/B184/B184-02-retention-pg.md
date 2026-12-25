# B184-02 retention specs on real Postgres

Status: report
Owner: lead

Ran on Postgres 16 (local, scripts/org/cloud_setup.py env), `TEST_TYPE=integration:modules`, main dd5df5a:
- `src/modules/privacy-request/__tests__/{storage,order-email-g5,rules.unit}.spec.ts`
- `src/modules/support/__tests__/storage.spec.ts`

Result: 4 suites, 52 tests passed, 0 failed. No spec-setup fixes needed.

Note: the B182-06 dry-run spec (`data-retention-dryrun.unit.spec.ts`, task/B182-06-retention-dryrun a222c61) uses in-memory fakes by design; the real SQL retention filters are exercised by the suites above (retention-run, contact/message/order-email cutoffs). Not run: full integration:http suite.
