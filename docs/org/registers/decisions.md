# Decision register

Status: authoritative
Owner: CEO

| ID | Date | Decision | Reason | Alternatives | Consequences | Owner | Approval to change |
|---|---|---|---|---|---|---|---|
| D-001 | 2026-11-25 | Constitution and approval matrix (02-constitution.md) | Owner requires clear escalation rules | none | Changes need owner approval | Owner/CEO | Owner |
| D-002 | 2026-11-25 | Authoritative store: org docs in /mnt/project-files/autocommerce/org, statuses in the prompt checklist db | Persistent, shared by all threads, readable by Claude and owner | project memory only (too small, not structured); a repo (none attached) | Move docs into the repo once attached, keep the same rules | CEO | CEO, inform owner |
| D-003 | 2026-11-25 | Agents are created per task (subagents, Claude Code CLI, or threads); no standing per-role agents | Avoid idle cost and fake activity | always-on role threads | Org chart is a role catalogue | CEO | CEO |
| D-004 | 2026-11-25 | Anthropic models only, routed per 05-model-routing.md | Only models reachable here | external vendors | Reviewer diversity is by model tier and fresh context, not vendor | CEO | CEO |
| D-005 | 2026-11-25 | UPDATE STATUS = page fires a poke-only scheduled task bound to the CEO session + queues a request doc | Only mechanism that lets a button start real CEO work | client-side refresh (not real), Claude sample call from the page (cannot see files) | Needs the viewer's Claude Code Remote connector; fallback is a queued request | CEO | CEO |
| D-006 | 2026-11-25 | PROMPT-000 organisation approved as the permanent management system | Passed acceptance test | request changes | PROMPT-001 may start; code waits for repo | Owner | Owner |
| D-007 | 2026-11-26 | All owner approvals are collected in one dedicated approvals thread | Owner request | decision cards in each prompt thread | Prompt threads route approval asks via the coordinator/approvals thread | Owner | Owner |
| D-008 | 2026-11-26 | Standing owner authorisation to open, close, expand and link threads freely | Owner message in PROMPT-000 thread | ask each time | No approval needed for thread management | Owner | Owner |
| D-009 | 2026-11-26 | Owner allows as many agents/threads/sessions as is efficient | Owner message | ask per agent | CEO sizes the team by efficiency (05-model-routing.md) without asking | Owner | Owner |

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
