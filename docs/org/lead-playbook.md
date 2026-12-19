# Lead playbook (one page)

Status: active
Owner: lead

Standing rules for whoever leads next. Sources: [CLAUDE.md](../../CLAUDE.md), [token policy](07-token-efficiency-policy.md), `briefs-0915/COMMON-A2A.md` in the project files.

## Start in three calls
1. `bash scripts/org/lead-status.sh`: last events, unreviewed DONE shas, open Q, last 24 h decisions, open PRs.
2. Read the newest handover ([handover-next-lead.md](handover-next-lead.md)) and the newest `batch-B*` file.
3. Keep at least 6 ready briefs queued; write the next batch file when the queue drops below 6.

## Merge rule (D-019)
Merge only via PR, with "Create a merge commit", only when CI is green on the exact head, review and acceptance are done, no check bypassed, never to `main` directly. Report every merge. Never loosen or skip a test to get green.

## Equivalence rule
When a landing PR re-applies already accepted work, prove it with `scripts/org/own-diff-equal.sh` (own diff equals the accepted diff, apart from main merges) and put the output in the PR description. A different diff needs a new review.

## Model and review rules
- opus only for payments, security, concurrency, data-loss and architecture; sonnet for everything else, including leads and the coordinator. Every brief line carries `model=`.
- Independent review only for money, security, data-loss and concurrency changes: diff-only, two reviewers only for payments and security. Fix rounds go back to the original worker.
- Reviews claim a number first: `bash /mnt/project-files/state/next_ir.sh <BRIEF-ID>` (never "last + 1").

## Sessions and briefs
- Max 3 briefs per session; rotate a session at about 100k context and a lead at about 40k, with a handover file.
- A worker's final report is the free-slot signal: hand the next brief to that session in the same turn, and resolve finished threads.
- Briefs: at most 12 lines, exact files and commands, pointer to COMMON-A2A. Batch 3-5 small sonnet items per brief.

## A2A format
One line, `key=value`: `DONE id= sha= br= gates= rep= next=`, `REV ir= id= sha= v=ACCEPT|CHANGES h= m= l= rep=`, `FAIL id= why= need=`, `Q`, `ASSIGN id= to=`, `DEC id= pick= why=`. Append to the ledger: `bash /mnt/project-files/state/ledger.sh append EV ID k=v ...` (mount is noexec). Read only the tail.

## Hard stops
No live Stripe, real orders, ads, paid services, production deploys or customer messages without the owner's explicit approval. The owner's to-dos stay in [owner-launch-todo](../operations/owner-launch-todo.md).
