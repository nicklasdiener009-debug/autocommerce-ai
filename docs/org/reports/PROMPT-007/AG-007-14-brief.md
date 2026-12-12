# AG-007-14: catalogue import must not publish into a store channel
Model: sonnet. Read [review-fix-common.md](review-fix-common.md) first.
## Fix (S-03 Medium)
`apps/backend/src/modules/catalogue-import/lib/apply.ts:160-188` (`publishLast`) links `ctx.targets.sales_channel_id` (resolved from `CATALOGUE_IMPORT_SALES_CHANNEL`) and publishes. Refuse when that channel belongs to a store profile (store_launch `findStoreByChannel` or equivalent read). Refuse early at plan/target resolution if possible, with a coded error `import_target_is_store_channel`, and again at apply as a guard. Nothing is linked or published.
## Files
apps/backend/src/modules/catalogue-import/** and its tests, apps/backend/integration-tests/http/catalogue-import.spec.ts. Read-only use of store-launch.
## Acceptance
- Test: a store profile on channel X, import targeting X → refused, no product linked to X, none published.
- Existing import tests still pass. Gates per common.md.
