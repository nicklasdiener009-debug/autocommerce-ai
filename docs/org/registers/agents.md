# Agent registry

Status: authoritative
Owner: CEO

| Agent ID | Role | Mechanism | Model | Assignment | Status | Tokens / duration / cost (as reported) | Revisions | Outcome |
|---|---|---|---|---|---|---|---|---|
| CEO-000 | CEO | Project thread session | claude-opus-5-5 | PROMPT-000 | CLOSED after owner approval | n/a | – | – |
| AG-000-01 | QA/Tools developer | Claude Code CLI headless, worktree /home/user/wt/T-000-01 | sonnet | T-000-01 | CLOSED | run 1: $0.1819, 42.1 s, 7,373 out tok; rev 1: $0.2778, 28.4 s (CLI-reported, list price) | 1 | ACCEPTED after 1 revision |
| AG-000-02 | Independent reviewer | Subagent (Agent tool), read-only | haiku | Review T-000-01 | CLOSED | 58,308 tokens, 49.2 s; cost n/a | 0 | Found 1 major + 4 minor defects, all reproduced by CEO |
| CEO-001 | CEO | Project thread session (PROMPT-001) | claude-opus-5-5 | PROMPT-001 | ACTIVE | n/a | – | – |
| AG-001-01 | Claude Code Engineer (org migration + docs validator) | Claude Code CLI headless, worktree /home/user/wt/T-001-01 | sonnet | T-001-01 | CLOSED | run 1: $0.13, 19 s, blocked (git calls needed approval, nothing written); run 2: $0.55, 154 s, 23,699 out tok (CLI-reported) | 1 re-dispatch | ACCEPTED (CEO verified 32 sha256 matches, 49 tests pass) |
| AG-001-02 | GitHub/DevOps + Claude Code Engineer (eng docs, CLAUDE.md, CI) | Claude Code CLI headless, worktree /home/user/wt/T-001-02 | sonnet | T-001-02 | CLOSED | $0.57, 179 s, 26,273 out tok (CLI-reported) | 0 | COMPLETED, awaiting independent review (git commit done by CEO) |
| AG-001-03 | CTO / Architect (stack evaluation, blueprint) | Project thread "Evaluate the AutoCommerce technology stack" | thread default model (coordinator did not set one) | T-001-03 | ACTIVE | n/a | – | – |

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: added PROMPT-001 agents.
