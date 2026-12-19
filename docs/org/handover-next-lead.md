# Handover for the next lead

Status: snapshot 2026-12-19 09:20Z (regenerate before relying on it)
Owner: lead

Facts below come from the ledger and the GitHub PR list on that date; verify with `bash scripts/org/lead-status.sh`. Rules: [lead-playbook.md](lead-playbook.md).

## Merged this week (newest first)
PR 136 return refund cap; 133 B136-07 storefront/UX/CI; 142 own-diff-equal.sh; 126 B136-03 order-ops money; 135 B161 batch; 140 launch-alert-events spec fix; 134 accountant export; 129 Stripe disputes in the ledger; 130 B136-06 jobs/GDPR/alerts/feeds; 125 B136-01 read-cache; 127 B136-04 finance/VAT; 120 wave 2c integration (d302af52, 18 Dec).

## Open PRs (snapshot)
| PR | Branch | Note |
|---|---|---|
| 150 | task/B173-02-e2e-pause | e2e log tails (B173-02) |
| 149 | task/B172-07-main-green | main red triage |
| 148 | task/B171-11-return-close-refund-pr | return close creates refund |
| 147 | task/B172-01-chaos-tests-landing | chaos tests landing |
| 146 | task/B171-10-supplier-outage | supplier outage mode |
| 145 | task/B171-08-admin-deps | admin auth hardening, tooling-tests red |
| 144 | task/B169-11-image-followups | image mirror, accepted IR-218 |
| 143 | task/B168-10-legal-chain | withdrawal, complaints, GPSR |
| 141 | task/B164-11-launch-tooling | launch tooling, accepted IR-209, needs restack |
| 139, 138, 137, 132, 131, 128 | B163-03, B165-06, B163-02, B157-03, PR-payments, B136-05 | see `pr-board.sh` or `lead-status.sh` |
| 121-124, 74 | dependabot | fast-check, jest, eslint 10, react-i18next, medusa group; low priority |
| 106, 84 | D-023 compact context; multi-store spike (draft, do not merge) | stale |

`scripts/org/pr-board.sh` (B172-02) is not on main yet; until then use `scripts/org/lead-status.sh`, which lists open PRs via `gh api`.

## Next steps
1. Land accepted branches in order of dependency (main must be green first: B172-07 PR 149). B173-03 lands B172-04 and B172-05, B172-06 only after B173-01 ACCEPT.
2. Write the capsules still listed in [capsules/README.md](capsules/README.md) as each feature merges.
3. Owner items only: seller identity, Stripe access and live yes ([owner-launch-todo](../operations/owner-launch-todo.md)).
