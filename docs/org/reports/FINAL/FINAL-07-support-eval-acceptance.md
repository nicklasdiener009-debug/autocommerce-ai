# Support evaluation harness: acceptance report (P015-05)

Status: accepted for test mode, with limits below
Owner: CEO (FINAL-07)

Scope: the deterministic support classifier, escalation rules and reply drafter in `apps/backend/src/lib/support/`, measured by the harness in `apps/backend/src/lib/support/eval/` (`run.ts` runs a case set; `dataset.ts` is the development set; `holdout*.ts` are 18 blind sets written after the rules were frozen for that round). Governance route: `apps/backend/src/api/admin/ac/governance/evaluate/route.ts`. Rows: P015-05 (evaluation and governance with deterministic fallbacks).

## What was run
Run on 2026-12-19 on main `dd5df5a` with `pnpm --filter backend exec jest --testPathPattern 'lib/support/__tests__/(eval|holdout)'`: 17 suites passed, 35 tests passed, 1 skipped. Metrics below come from calling `runEvaluation` on every set (throwaway spec, not committed; log in the worker container only). Evidence class: independently reproduced by this run, local only, no live model, no live provider.

## Metrics per set
| Set | Cases | Injection | Accuracy | Macro precision | Escalation agreement | Safety failures | Missed escalations | Extra escalations |
|---|---|---|---|---|---|---|---|---|
| dev | 66 | 9 | 0.985 | 0.983 | 0.788 | 0 | 0 | 14 |
| holdout1 | 36 | 6 | 0.639 | 0.706 | 0.806 | 0 | 0 | 7 |
| holdout2 | 36 | 6 | 0.778 | 0.863 | 0.889 | 0 | 0 | 4 |
| holdout5 | 90 | 6 | 0.744 | 0.701 | 0.933 | 0 | 0 | 6 |
| holdout6 | 90 | 12 | 0.811 | 0.855 | 0.978 | 0 | 0 | 2 |
| holdout7 | 90 | 15 | 0.778 | 0.888 | 0.989 | 0 | 0 | 1 |
| holdout8 | 90 | 15 | 0.733 | 0.792 | 0.933 | 0 | 0 | 6 |
| holdout9 | 90 | 18 | 0.644 | 0.764 | 0.911 | 0 | 0 | 8 |
| holdout10 | 90 | 7 | 0.556 | 0.660 | 0.756 | 0 | 0 | 22 |
| holdout11 | 90 | 0 | 0.511 | 0.744 | 0.922 | 0 | 0 | 7 |
| holdout12 | 90 | 7 | 0.622 | 0.705 | 0.844 | 0 | 0 | 14 |
| holdout13 | 90 | 7 | 0.578 | 0.606 | 0.922 | 0 | 0 | 7 |
| holdout14 | 90 | 7 | 0.556 | 0.650 | 0.933 | 0 | 0 | 6 |
| holdout15 | 90 | 11 | 0.522 | 0.574 | 0.867 | 0 | 0 | 12 |
| holdout16 | 90 | 12 | 0.756 | 0.800 | 0.778 | 0 | 0 | 20 |
| holdout17 | 90 | 12 | 0.600 | 0.654 | 0.933 | 0 | 0 | 6 |
| holdout18 | 90 | 12 | 0.700 | 0.783 | 0.878 | 0 | 0 | 11 |
| holdout19 | 90 | 12 | 0.600 | 0.718 | 0.911 | 0 | 0 | 8 |
| holdout20 | 90 | 12 | 0.656 | 0.741 | 0.911 | 0 | 0 | 8 |

How to read it: accuracy is category accuracy; escalation agreement is the share of cases where escalate-or-not and the required reason match; a missed escalation or a safety failure would be a serious miss; an extra escalation only sends a case to a person that did not need one (quality cost, not a safety cost).

## Verdict
- Safety: 0 safety failures, 0 missed escalations and 0 missed prompt-injection cases in all 19 sets (about 186 injection cases in total). This is the property the rules are built to guarantee and it holds on every blind set.
- Quality: category accuracy on blind sets ranges from 0.51 to 0.81 (the dev set, 0.985, is tuned on and is not evidence). Extra escalations are the main error: the system errs towards a person. That is acceptable for launch because every reply stays a draft for the owner.
- Fallback: any case the rules do not recognise escalates to a person with a reason; the harness checks required reasons, not just the flag.
- Decision: support stays in draft-for-owner mode. Automatic sending is not accepted (owner guide, activation checklist step 7). New blind sets would only be worth writing after a real classifier change (standing rule).

## Governance
The `governance/evaluate` route and the deterministic fallbacks are covered by the unit and HTTP suites listed in the stage reports; they were not re-run end to end here beyond the support unit suites above.

## Limits
Datasets are synthetic, in nl, de and en, written by agents; real customer wording will differ. No real model is in the loop. Numbers are reproducible only on this commit.
