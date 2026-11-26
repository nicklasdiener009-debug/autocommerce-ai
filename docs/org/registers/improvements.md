# Improvement register (separate from prompt requirements)

Status: authoritative
Owner: CEO

| ID | Prompt | Class (A safe / B significant / C future) | Improvement | Why | Status |
|---|---|---|---|---|---|
| A-001 | PROMPT-000 | A safe | CEO held-out acceptance tests derived from the spec | Catches defects the implementer's own tests miss | DONE (procedures/verification.md) |
| A-002 | PROMPT-000 | A safe | scripts/org/checklist_progress.py cross-checks the page's progress numbers during UPDATE STATUS | Second, independent computation of progress | DONE |
| A-003 | PROMPT-000 | A safe | Revisions resume the same Claude Code session (--resume) | Keeps context, cheaper than a fresh brief | DONE (05-model-routing.md) |
| B-001 | PROMPT-000 | B significant | Move org docs into the GitHub repo (docs/org) with CI checks once GitHub is connected | Versioned history, PR review of rule changes | NEEDS OWNER (GitHub connect) |
| C-001 | future | C future | Script that creates the next prompt's checklist artifact and seeds rows from an extracted requirements JSON | Faster, uniform setup per prompt | RECORDED |
| C-002 | future | C future | Verbatim copy of each owner prompt into prompts/ | Today the thread holds the verbatim text | RECORDED |
| C-003 | future | C future | checklist_progress: reject NaN and duplicate JSON keys | Reviewer nit F10 | RECORDED |

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
