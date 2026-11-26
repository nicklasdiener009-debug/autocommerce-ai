# Agent registry

Status: authoritative
Owner: CEO

| Agent ID | Role | Mechanism | Model | Assignment | Status | Tokens / duration / cost (as reported) | Revisions | Outcome |
|---|---|---|---|---|---|---|---|---|
| CEO-000 | CEO | Project thread session | claude-opus-5-5 | PROMPT-000 | CLOSED after owner approval | n/a | – | – |
| AG-000-01 | QA/Tools developer | Claude Code CLI headless, worktree /home/user/wt/T-000-01 | sonnet | T-000-01 | CLOSED | run 1: $0.1819, 42.1 s, 7,373 out tok; rev 1: $0.2778, 28.4 s (CLI-reported, list price) | 1 | ACCEPTED after 1 revision |
| AG-000-02 | Independent reviewer | Subagent (Agent tool), read-only | haiku | Review T-000-01 | CLOSED | 58,308 tokens, 49.2 s; cost n/a | 0 | Found 1 major + 4 minor defects, all reproduced by CEO |

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
