# Agent lifecycle

Status: authoritative
Owner: CEO

## A. Creation
1. Allocate ID: AG-<prompt>-<nn> (e.g. AG-000-01). Add a row to registers/agents.md.
2. Write the brief from templates/agent-brief.md: role, task, deliverables, acceptance criteria, context files (paths only), interfaces, tools and permission level, dependencies, model and effort, report format, restrictions.
3. Save the brief to reports/<prompt>/<agent-id>-brief.md, then launch the agent with it.

## B. Execution rules (included in every brief)
- Inspect existing work before changing it. Stay in the assigned files/worktree.
- Follow approved decisions; if the brief conflicts with one, stop and report the conflict.
- Test what you build. Do not claim unverified functionality works.
- No secrets, no network writes, no irreversible actions.

## C. Completion report
The agent's final message must follow templates/completion-report.md (14 items). The CEO saves it as reports/<prompt>/<agent-id>-report.md unchanged.

## D. CEO evaluation
Mark the checklist item WAITING FOR REVIEW. Inspect real deliverables (files, diffs), run tests yourself, check each acceptance criterion, use an independent reviewer for important work. Record findings in the item's review notes.

## E. Task outcome statuses
ACCEPTED · ACCEPTED WITH MINOR FOLLOW-UP · REVISION REQUIRED · REJECTED · BLOCKED.
On REVISION REQUIRED send precise, numbered corrections (SendMessage to the same agent keeps its context). After 2 failed revisions: change approach, change agent/model, or escalate.

## F. Closure
Record result in registers/tasks.md, update checklist evidence, record decisions, notify dependants, mark agent CLOSED in registers/agents.md (background agents end on their own; TaskStop if still running).

## Checklist requirement statuses (prompt checklists)
NOT STARTED · IN PROGRESS · WAITING FOR DEPENDENCY · WAITING FOR REVIEW · REVISION REQUIRED · COMPLETED · VERIFIED · BLOCKED · NOT APPLICABLE (reason required).
COMPLETED = implemented. VERIFIED = CEO checked it against its criteria with evidence. An agent's statement alone never yields VERIFIED.

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO (review fixes): completion report has 14 items (item 14 git reference).
