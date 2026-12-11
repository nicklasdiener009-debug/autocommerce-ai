# UPDATE STATUS — reconciliation procedure

Status: authoritative
Owner: CEO

Trigger (page v3, from 2026-11-26): the owner presses UPDATE STATUS once. The page (1) writes `reconcile_requests/<id>` to the checklist db and (2) posts a comment on the button with `comments.sendToClaude`, which wakes the Claude session watching the artifact. No scheduled task, connector or comment typing is involved. The page shows the latest request's state live (saved, Claude updating, finished with summary). If Claude cannot be reached (not an editor, no session, consent refused), the page says why in plain words; the request stays queued, and typing "update status" in the prompt thread also works.

The page never changes statuses by itself. Only this procedure does.

## Steps (CEO)
1. Read the checklist db: `reqs`, `improvements`, `reconcile_requests`, `meta` (ArtifactData list).
2. Read reports/<prompt>/ for agent completion reports newer than the last reconciliation.
3. Read registers/tasks.md rows for the prompt.
4. Check files and git: existence and mtime of every deliverable path named in evidence; `git log`/`git status` in any repo or worktree named. Skip files unchanged since the last reconciliation (compare mtime with meta.last_reconciled_at).
5. Re-run the tests named in evidence when their inputs changed since they last passed (scripts/org/checklist_progress.py and other test commands are listed in the evidence field).
6. For each requirement: confirm evidence exists and still holds; downgrade VERIFIED to REVISION REQUIRED if evidence broke; upgrade COMPLETED to VERIFIED only after own check.
7. Flag missing evidence and conflicts in `review_notes`; add a `history` entry for every status change.
8. Recompute progress with scripts/org/checklist_progress.py on the exported reqs (the page shows the same numbers computed live).
9. Record blockers.
10. Write `reconciliations/<id>` {requested_at, finished_at, changed: [...], summary, blockers} and update `meta.last_reconciled_at`; mark the request doc processed with `processed_at` and a one-line `summary` (the page shows it).
11. Reply to the button comment with the one-line summary (ArtifactComments) and resolve that comment thread; post to the prompt thread only if something needs the owner.

## No polling
No scheduled polling. Reconciliation runs on: owner button, owner message, agent completion, review result, test completion, commit/merge.

## Practical notes
- ArtifactData `file_path` writes must use files on local disk (the scratchpad), not /mnt/project-files (network mount fails the approval check).
- Checklist artifact for PROMPT-000: https://claude.ai/artifact/3vMxns6CKTUSa4EEGMsH5m
## PROMPT-001 design change (A-006)
- Each prompt checklist uses its own poke-only task bound to that prompt's CEO session (PROMPT-001: `trig_01Vwg3H7TEaNNLXVgS4Lsdx4`; PROMPT-000 keeps `trig_01943uxKNkDFXBjQt7dAMeSN`).
- The queued request document is the primary record. The CEO reads `reconcile_requests` where `processed == false` at the start of every turn in that prompt thread, so a press is never lost even when the wake fails.
- The page stores the full error code and message of a failed wake in `wake_error`. PROMPT-000 presses at 23:13 UTC recorded only `wake: tool_error`; cause unknown, the CEO's own fire of the same task succeeded.
- The page tells the owner the request is saved and that typing "update status" in the prompt thread starts it at once.
- Evidence paths now refer to the repository (docs/org/, scripts/org/checklist_progress.py).

## PROMPT-001 finding (rec-2, 2026-11-26)
- The owner's presses returned `failed to fire trigger: the requested resource was not found`: the prompt's scheduled task is project-scoped and the owner's connector cannot see it. The CEO's own fire works.
- Second wake path (page v2): "Send update status to Claude" opens the artifact comment composer; a comment sent to Claude wakes the session watching the artifact. Untested from the owner's view.
- Timestamps in reconciliation records come from `date -u` at write time, never from an estimate (two records were stamped ahead of the clock in PROMPT-000 and PROMPT-001 and then corrected).
- Page source: [../checklist/prompt-001.html](../checklist/prompt-001.html).

## PROMPT-001 redesign (page v3, owner request 2026-11-26 01:25 UTC)
- Why: the owner's presses all failed through the scheduled task ("resource not found"), and the v2 fallback needed a second button plus typing in a comment box.
- Now: one press, `sendToClaude` from the page (capabilities `db`, `user`, `comments` full form). First press asks the owner once to allow the page to comment for them.
- The scheduled task path and its `mcp` capability are removed from the PROMPT-001 page. The PROMPT-000 page is closed history and keeps its old design.

## Page v4 after the account migration (2026-12-11, D-035)
The previous account's checklist pages and their databases are unreachable. From 2026-12-11 one page serves all programmes: https://claude.ai/artifact/8hR9RE1vDdtdTZxukpxzt8 (slug `3e5499f4-7369-463b-9b5a-3d303b977181`, source [programme-checklist.html](../checklist/programme-checklist.html), capabilities `db` and `comments`).
- Press: the page writes `reconcile_requests/<REQ-id>` (`state: saved`), then calls `comments.sendToClaude` anchored on the button with the request id, then stores `state: sent` (or `not_sent` with `wake_error`). The comment wakes the CEO session that published the page or called `watch` on it.
- Watching: a new CEO session calls `watch` on the slug first. Without a watching session the page reports `no_session`; the request stays saved and the CEO processes every `reconcile_requests` document whose `processed` is false at the start of its next turn.
- Manual fallback, labelled on the page: write "update status" in the CEO thread.
- CEO steps for v4 (they replace steps 1, 8 and 10 above; the others stay):
  1. Read `reqs`, `reconcile_requests` (unprocessed), `reconciliations` from the page database and `docs/org/checklist/programme-checklist.json`; set the request's `state: in_progress` and `started_at`.
  2. Check live evidence: open and merged PRs and their check runs on the exact heads, branches, reports, the threads' latest results, test runs named in rows.
  3. Change a status only with evidence; add a `history` entry for each change; a defect moves a row backwards honestly.
  4. Validate first: `python3 scripts/org/checklist_validate.py`, then compute progress with `python3 scripts/org/checklist_progress.py docs/org/checklist/programme-checklist.json`.
  5. Write the changed rows to the page database and the JSON file, append a reconciliation record (`REC-NNNN`) to both, mark the request `processed: true` with `processed_at` and a one-line `summary`, reply in the button's comment thread, and push the JSON change on the CEO's branch (merged by PR like any change).
- Steps 6 and 7 above use the ac-checklist/2 statuses (`IMPLEMENTED`, `AWAITING REVIEW`, `AWAITING VERIFICATION`, `VERIFIED`, ...) and the row `history` field; `COMPLETED`, `WAITING FOR REVIEW` and `review_notes` apply only to the PROMPT-000..004 pages. Step 11 is step 5 here.
- Reconciliations the CEO starts itself (agent completion, review, test, merge) are recorded with trigger `ceo`.
- Times come from `date -u`. No scheduled task is created for any of this.

## Change log
- 2026-12-11 Restoration CEO: page v4 after the account migration (D-035).
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: PROMPT-001 design change section (A-006).
- 2026-11-26 PROMPT-001 CEO (review fixes): trigger sentence points to per-prompt tasks (F-04).
- 2026-11-26 PROMPT-001 CEO: rec-2 finding, comment wake path, timestamp rule.
- 2026-11-26 CEO: page v3 one-press design (sendToClaude); steps 10-11 updated.
