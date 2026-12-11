# Agent brief — <AGENT-ID> (<role>)

Status: authoritative
Owner: CEO

Programme: <PROGRAMME> · Stage: <STAGE> · Prompt: <PROMPT-ID> · Task: <TASK-ID> · Model: <model> · Effort: <effort> · Permission level: <R0|R1|C1|I1>

## Objective and context
Business context: <what the business needs and why>
Technical context: <relevant background by file path>

## Task
<one paragraph>

## Deliverables (exact paths)
- ...

## Acceptance criteria
1. ...

## Context (read only these)
- <path> — why

## Interfaces / contracts to respect
- ...

## Allowed changes
Only: <paths>. Do not touch anything else.

## Must not modify
- <files, systems, settings explicitly out of bounds>

## Security restrictions
- Permission level as above; secrets by name only; no production access, spending or external messages.

## Financial constraints
- €0 budget (D-014): no paid APIs, credits, infrastructure, licences or live commercial actions (owner instruction 2026-12-11, sections 27-28).

## Git instructions
- Worktree `../wt/<TASK-ID>`, branch `task/<TASK-ID>-<slug>`; Conventional Commits with the task ID; never push; run shell commands one at a time (compound commands are blocked in headless CLI runs).

## Dependencies
- ...

## Testing requirements
- command(s) to run and what must pass

## Restrictions
No secrets, no network writes, no pushes, no deletions outside your paths, do not change shared decisions; report conflicts instead.

## Report
End with a report in exactly the format of templates/completion-report.md.

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-12-11 Restoration CEO: programme/stage, business vs technical context and financial constraints, so every field of owner instruction section 11 is covered (RST-C07).
- 2026-11-26 PROMPT-001 CEO: added objective/context, must-not-modify, security restrictions and git instructions sections (PROMPT-001 §6.4).
