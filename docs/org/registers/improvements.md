# Improvement register (separate from prompt requirements)

Status: authoritative
Owner: CEO

| ID | Prompt | Class (A safe / B significant / C future) | Improvement | Why | Status |
|---|---|---|---|---|---|
| A-001 | PROMPT-000 | A safe | CEO held-out acceptance tests derived from the spec | Catches defects the implementer's own tests miss | DONE (procedures/verification.md) |
| A-002 | PROMPT-000 | A safe | scripts/org/checklist_progress.py cross-checks the page's progress numbers during UPDATE STATUS | Second, independent computation of progress | DONE |
| A-003 | PROMPT-000 | A safe | Revisions resume the same Claude Code session (--resume) | Keeps context, cheaper than a fresh brief | DONE (05-model-routing.md) |
| B-001 | PROMPT-000 | B significant | Move org docs into the GitHub repo (docs/org) with CI checks once GitHub is connected | Versioned history, PR review of rule changes | DONE in PROMPT-001 T-001-01 (pending merge of PR #1) |
| C-001 | future | C future | Script that creates the next prompt's checklist artifact and seeds rows from an extracted requirements JSON | Faster, uniform setup per prompt | RECORDED |
| C-002 | future | C future | Verbatim copy of each owner prompt into prompts/ | Today the thread holds the verbatim text | DONE for PROMPT-001 (prompts/PROMPT-001.md, extracted with sha256); keep for later prompts |
| C-003 | future | C future | checklist_progress: reject NaN and duplicate JSON keys | Reviewer nit F10 | RECORDED |
| A-004 | PROMPT-001 | A safe | Add a free secret scanner (gitleaks Docker image) as a CI job | Compensates for missing GitHub secret scanning (R-007) | DONE (`secrets` job) |
| A-005 | PROMPT-001 | A safe | Pin GitHub Actions to full commit SHAs (Dependabot keeps them current) | Supply-chain hardening; needs SHA lookup outside this session | DONE 2026-11-26 (all actions SHA-pinned; images digest-pinned) |
| A-006 | PROMPT-001 | A safe | UPDATE STATUS page stores the full wake error message and treats the queue as the primary record | PROMPT-000 owner presses failed with an unexplained tool_error | DONE |
| B-002 | PROMPT-001 | B owner | Retire /mnt/project-files/autocommerce/org after PR #1 merges (keep as archive or delete) | Avoid two copies | DECIDED (D-018): archive now, delete at PROMPT-002 start |
| C-004 | future | C future | Generate the checklist seed from the prompt text automatically | Faster setup | RECORDED |
| C-005 | future | C future | Add `Topic:` lines to governing docs so the duplicate-authoritative check has data | Review F-15 | RECORDED |
| C-006 | future | C future | Create a `task` issue label or drop it from the template | Review F-17 | RECORDED |
| A-007 | PROMPT-001 | A safe | Write record timestamps from `date -u`, never estimated | Two timestamps were written ahead of the clock and corrected | DONE (update-status.md) |
| A-008 | PROMPT-001 | A safe | Move pnpm/action-setup to a release that runs on Node 24 | Stack CI logs a Node 20 deprecation warning for pnpm/action-setup@v4 (run 45733290890) | DONE 2026-11-26 (pnpm/action-setup v6.1.1, supersedes Dependabot PR #5) |
| B-003 | PROMPT-001 | B owner | Owner turns on free repo settings: auto-delete head branches, Dependabot alerts and Dependabot security updates (security review L-8) | Settings API is blocked from this session (R-008) | DONE 2026-11-26 12:36 UTC (reported by the approvals thread; not CEO-verifiable, R-008) |
| A-009 | RESTORATION | A safe | checklist_validate.py: escape control characters in the id part of each output line (review AG-RST-03 N1) | Keeps one line per problem | RECORDED |
| A-010 | RESTORATION | A safe | checklist_validate.py: report each duplicate key once and look up the row id once per object (N2, quadratic on 32k duplicates) | Bounded output and time | RECORDED |
| C-003 | RESTORATION | C future | Script that writes reconciliation changes to both the page database and the JSON file from one change list | One source for both copies | RECORDED |

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: added PROMPT-001 improvements.
- 2026-11-26 PROMPT-001 CEO: C-005, C-006; A-004 done.
- 2026-11-26 PROMPT-001 CEO: A-007.
- 2026-11-26 PROMPT-001 CEO: C-002 done for PROMPT-001; A-008, B-003 added.
- 2026-11-26 CEO: B-002 decided (D-018).
- 2026-11-26 CEO: A-005 and A-008 done.
- 2026-11-26 12:36 UTC CEO: B-003 done (reported).
- 2026-12-11 Restoration CEO: A-009, A-010, C-003.
