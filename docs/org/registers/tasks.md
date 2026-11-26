# Task registry

Status: authoritative
Owner: CEO

| Task | Prompt | Description | Pri | Business imp. | Tech risk | Effort | Agent | Depends on | Acceptance | Status | Review |
|---|---|---|---|---|---|---|---|---|---|---|---|
| T-000-01 | PROMPT-000 | Demo: scripts/org/checklist_progress.py (progress metrics for checklists) | P2 | Low (demo, reused by UPDATE STATUS) | Low | S | AG-000-01 impl (Claude Code CLI, sonnet), AG-000-02 review (subagent, haiku) | R-010,R-012,R-028,R-031 | Spec in reports/PROMPT-000/AG-000-01-brief.md + CEO held-out tests | ACCEPTED (VERIFIED) | Rev 1 after AG-000-02 + CEO findings; 23 agent tests + 14 CEO held-out tests pass |
| T-001-01 | PROMPT-001 | Migrate org docs to docs/org + docs validator | P0 | High | Low | M | AG-001-01 | – | AG-001-01-brief.md | ACCEPTED (VERIFIED by CEO) | sha256 + tests re-run by CEO |
| T-001-02 | PROMPT-001 | Stack-neutral eng docs, CLAUDE.md, security baseline, CI, templates | P0 | High | Medium | M | AG-001-02 | – | AG-001-02-brief.md | WAITING FOR REVIEW | independent review pending |
| T-001-03 | PROMPT-001 | Stack evaluation, blueprint, system overview, repo structure | P0 | High | High | L | AG-001-03 | – | AG-001-03-brief.md | IN PROGRESS | owner decision D-010 |

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: added PROMPT-001 tasks.
