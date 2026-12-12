# Agent brief — <AGENT-ID> (<role>)

Status: authoritative
Owner: CEO

Programme: <PROGRAMME> · Stage: <STAGE> · Prompt: <PROMPT-ID> · Task: <TASK-ID> · Model: <opus|sonnet|haiku> (rule 1/43) · Effort: <effort> · Permission level: <R0|R1|C1|I1>

Start with [CONTEXT-PACK.md](../CONTEXT-PACK.md) and follow the [standing efficiency rules](../07-token-efficiency-policy.md#standing-efficiency-rules-2026-12-11): targeted tests while working, full suites once, merge main once, one final report.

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
End with a report in exactly the format of templates/completion-report.md. The message to the lead is at most 15 lines: head SHA, gates one line each, open decisions (efficiency rule 28).

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-12-11 Restoration CEO: programme/stage, business vs technical context and financial constraints, so every field of owner instruction section 11 is covered (RST-C07).
- 2026-12-11 PROMPT-009..015 CEO: model tag, context pack and efficiency rules link, 15-line lead message.
- 2026-11-26 PROMPT-001 CEO: added objective/context, must-not-modify, security restrictions and git instructions sections (PROMPT-001 §6.4).
