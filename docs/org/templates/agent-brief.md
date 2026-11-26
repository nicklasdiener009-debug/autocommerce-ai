# Agent brief — <AGENT-ID> (<role>)

Status: authoritative
Owner: CEO

Prompt: <PROMPT-ID> · Task: <TASK-ID> · Model: <model> · Effort: <effort> · Permission level: <R0|R1|C1|I1>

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
