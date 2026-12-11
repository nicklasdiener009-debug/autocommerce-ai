# Handoff: open work on 2026-12-11

For anyone, person or agent, who continues this work in another session. Read `CLAUDE.md` and [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.1 first.

## Where everything is
| Branch | PR | State |
|---|---|---|
| `claude/security-overrides` | 82 | Fixes 6 of 7 security alerts. Independent review: merge. All checks passed on e6e8cae; the later docs commit has no CI result |
| `claude/checkout-price-guard` | 83 | Stops checkout at outdated prices. Independent review: merge. All checks passed on 8399393 |
| `claude/multi-store-spike` | 84 | Experiment for PROMPT-007, do not merge. Nine tests prove separate prices per store |
| `claude/validation-test-run` | 85 | **All PROMPT-006 work**: rules, storage, images, storefront images, validation run, admin routes, expiry. Continue from here. Do not merge as it is: the CI step for the module integration tests is missing |

## Blocked on the owner
- The repository is **public** since 2026-12-11, by the owner's decision, and GitHub Actions runs again. Never commit personal data, secrets or anything the owner would not publish. Draft security details outside the repository until they are fixed.
- **Workflow permission**: the GitHub login used so far may not change `.github/workflows`. The missing step in `e2e.yml` is "Backend module integration tests" (`pnpm --dir apps/backend run test:integration:modules`), right before "Backend HTTP integration tests" in the `backend-integration` job.
- **Merges** need the owner's explicit yes for each PR.

## Threads that can run at the same time
Each thread uses its own branch and edits only its own files.

1. **Finish PROMPT-006 validation.** Start from `claude/validation-test-run`. Get an independent review of the run, expiry and price list changes, add the end-to-end tests, write `FINAL-REPORT.md`. Owns `apps/backend/src/lib/validation/**`, `src/modules/product-validation/**`, `src/api/admin/ac/validation/**`. Known gap: automatic promotions can lower a price and are not checked.
2. **Merge PR 82, then PR 83.** Wait for green checks and the owner's yes. Update PR 83 from `main` after PR 82 and wait for its checks. Owns only those two branches.
3. **Prepare PROMPT-007 (several stores).** Start from [the pricing spike](../PROMPT-007/multi-store-pricing-spike.md). Put its open questions (section 5) to the owner, then write the plan. Documents only until PROMPT-006 is merged. A store price list blocks validation today; PROMPT-007 must extend that rule.
4. **Prepare PROMPT-008 (measurement).** Start from [the measurement spike](../PROMPT-008/measurement-spike.md). Put its open questions (section 6) to the owner, then write the plan. Documents only. No collection of visitor data without the owner's decision on consent.
5. **Dependency updates.** PRs 73, 74, 76, 77, 79 and 80. Earlier advice: close 73 (TypeScript 7 breaks ESLint), merge 79 first, then 74, 76 and 80 each after a rebase and fresh checks; 77 can wait. Start after thread 2, because the lockfile changes.

Threads 1, 3 and 4 can start now. Thread 2 waits for the owner, thread 5 for thread 2.

## Evidence on the validation code
At 4bb65f0, on the owner's Mac: format, lint, typecheck and docs check passed; 2858 backend and 164 storefront unit tests passed. The module integration tests passed at d538b80 (553 tests). The complete HTTP suite passed at 4bb65f0: 14 files, 140 tests. The browser tests have not run on this version.

## Still to be decided by the owner
- Native review of the Dutch and German checkout messages.
- `supplier.recent_runs` passes after one to four failed runs in a row; is that acceptable?
