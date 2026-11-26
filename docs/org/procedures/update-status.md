# UPDATE STATUS — reconciliation procedure

Status: authoritative
Owner: CEO

Trigger: the owner presses UPDATE STATUS on a prompt checklist artifact. The page (1) writes a request document `reconcile_requests/<timestamp>` to the checklist db, and (2) fires that prompt's scheduled task (PROMPT-000: trig_01943uxKNkDFXBjQt7dAMeSN; PROMPT-001: trig_01Vwg3H7TEaNNLXVgS4Lsdx4, see the design change below) through the Claude Code Remote connector with the Prompt ID as text. The task wakes the CEO session of that prompt. If the connector call is unavailable to the viewer, the page says so and the request document stays queued; the CEO processes queued requests at its next turn, and the owner can also type "update status" in the thread.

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
10. Write `reconciliations/<timestamp>` {requested_at, finished_at, changed: [...], summary, blockers} and update `meta.last_reconciled_at`; mark the request doc processed.
11. Post a 3–6 line status summary to the prompt thread.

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

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: PROMPT-001 design change section (A-006).
- 2026-11-26 PROMPT-001 CEO (review fixes): trigger sentence points to per-prompt tasks (F-04).
- 2026-11-26 PROMPT-001 CEO: rec-2 finding, comment wake path, timestamp rule.
