# Agent brief — AG-000-01 (QA/Tools developer)

Status: record
Owner: CEO

Prompt: PROMPT-000 (demonstration) · Task: T-000-01 · Mechanism: Claude Code CLI, headless · Model: sonnet · Permission level: C1 (worktree only)

## Task
Implement a small Python 3 standard-library tool that computes checklist progress metrics for the organisation's prompt checklists.

## Deliverables (exact paths, relative to your working directory)
- tools/checklist_progress.py
- tools/test_checklist_progress.py (unittest)

## Specification
1. `compute(reqs)` takes a list of dicts, each with "id" (str) and "status" (str). Returns a dict with keys:
   total, applicable, not_applicable, implemented, verified, outstanding, blocked, awaiting_review,
   implementation_pct, verified_pct, by_status.
2. Valid statuses (exact, case-sensitive, after stripping leading/trailing whitespace):
   NOT STARTED, IN PROGRESS, WAITING FOR DEPENDENCY, WAITING FOR REVIEW, REVISION REQUIRED, COMPLETED, VERIFIED, BLOCKED, NOT APPLICABLE.
3. applicable = items whose status is not NOT APPLICABLE. implemented = applicable items with status COMPLETED, WAITING FOR REVIEW or VERIFIED. verified = VERIFIED. outstanding = applicable - verified. blocked = BLOCKED count. awaiting_review = WAITING FOR REVIEW count.
4. Percentages = round(100 * n / applicable, 1); 0.0 when applicable is 0.
5. by_status maps every one of the 9 statuses to its count (zero included).
6. Raise ValueError whose message contains the item id when an item has a missing or unknown status, and when an id appears twice.
7. CLI: `python3 tools/checklist_progress.py FILE` where FILE holds a JSON array of such items; prints the result of compute as JSON to stdout, exit 0. On invalid input (bad JSON, ValueError, missing file) print a one-line error to stderr and exit 2.

## Acceptance criteria
- All points of the specification hold.
- `python3 -m unittest discover -s tools -v` passes.
- Standard library only. No other files changed.

## Context
Nothing else to read; the spec above is complete.

## Allowed changes
Only tools/checklist_progress.py and tools/test_checklist_progress.py. Do not commit, push, or touch anything outside the working directory.

## Restrictions
No network, no secrets, no deletions.

## Report
Finish with a report in exactly this format (13 numbered sections):
1. Assignment 2. Work completed 3. Files created 4. Files modified 5. Important decisions 6. Tests performed (exact commands) 7. Test results 8. Known defects 9. Remaining work 10. Risks 11. Dependencies 12. Confidence and limitations 13. Recommended next steps

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
