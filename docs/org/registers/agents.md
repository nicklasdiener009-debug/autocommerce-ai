# Agent registry

Status: authoritative
Owner: CEO

| Agent ID | Role | Mechanism | Model | Assignment | Status | Tokens / duration / cost (as reported) | Revisions | Outcome |
|---|---|---|---|---|---|---|---|---|
| CEO-000 | CEO | Project thread session | claude-opus-5-5 | PROMPT-000 | CLOSED after owner approval | n/a | – | – |
| AG-000-01 | QA/Tools developer | Claude Code CLI headless, worktree /home/user/wt/T-000-01 | sonnet | T-000-01 | CLOSED | run 1: $0.1819, 42.1 s, 7,373 out tok; rev 1: $0.2778, 28.4 s (CLI-reported, list price) | 1 | ACCEPTED after 1 revision |
| AG-000-02 | Independent reviewer | Subagent (Agent tool), read-only | haiku | Review T-000-01 | CLOSED | 58,308 tokens, 49.2 s; cost n/a | 0 | Found 1 major + 4 minor defects, all reproduced by CEO |
| CEO-001 | CEO | Project thread session (PROMPT-001) | claude-opus-5-5 | PROMPT-001 | ACTIVE | n/a | – | – |
| AG-001-01 | Claude Code Engineer (org migration + docs validator) | Claude Code CLI headless, worktree /home/user/wt/T-001-01 | sonnet | T-001-01 | CLOSED | run 1: $0.13, 19 s, blocked (git calls needed approval, nothing written); run 2: $0.55, 154 s, 23,699 out tok; rev 1 (--resume): $0.71, 44 s (CLI-reported) | 1 re-dispatch + 1 revision | ACCEPTED (CEO verified 32 sha256 matches; 58 tests pass) |
| AG-001-02 | GitHub/DevOps + Claude Code Engineer (eng docs, CLAUDE.md, CI) | Claude Code CLI headless, worktree /home/user/wt/T-001-02 | sonnet | T-001-02 | CLOSED | $0.57, 179 s, 26,273 out tok (CLI-reported) | 0 | ACCEPTED after independent review AG-001-05 and security review AG-001-04; findings fixed by CEO (git commits done by CEO) |
| AG-001-03 | CTO / Architect (stack evaluation, blueprint) | Project thread "Evaluate the AutoCommerce technology stack" | thread default model (coordinator did not set one) | T-001-03 | CLOSED (same thread later ran T-001-07 as AG-001-07) | n/a | 0 | Delivered 7 docs; owner approved D-010/D-013 |
| AG-001-04 | Security engineer (independent review) | Project thread "Review AutoCommerce foundation security" | thread default model | T-001-04 | CLOSED | n/a | 0 | 0 critical, 0 high, 3 medium, 9 low; CEO fixed or recorded all |
| AG-001-05 | Independent reviewer | Subagent (Agent tool), read-only | opus (implementers were sonnet) | T-001-05 | CLOSED | 127,013 tokens, 251 s; cost n/a | 0 | ACCEPT WITH MINOR FOLLOW-UP, 17 findings, CEO reproduced F-02, F-06, F-10..F-14 by reading/tests |
| AG-001-06 | Claude Code workflow validation | Claude Code CLI headless, worktree /home/user/wt/T-001-06 | haiku | T-001-06 | CLOSED | $0.011, 27 s, 4,961 out tok (CLI-reported) | 0 | 8 of 8 steps evidenced; found the 13 vs 14 report-item inconsistency |
| AG-001-07 | Stack foundation engineer | Same project thread as AG-001-03 (stack thread), own branch task/T-001-07-stack-foundation | thread session (model not recorded) | T-001-07 | CLOSED | n/a (thread, not reported) | 0 | Skeleton built; `pnpm check` exit 0 from a fresh clone (agent-reported); Stack CI green on GitHub (CEO-verified) |
| AG-001-08 | Verification spike | Parallel project thread (D-015), own branch task/T-001-08-verification-spike | thread session (model not recorded) | T-001-08 | CLOSED | n/a (thread, not reported) | 0 | 6 PASS, 4 partly BLOCKED, 1 FAIL (V-11); OD-1/OD-2 decided as D-016/D-017 |

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: added PROMPT-001 agents.
- 2026-11-26 PROMPT-001 CEO: added AG-001-04..06, AG-001-01 revision.
- 2026-11-26 PROMPT-001 CEO (close): AG-001-02 and AG-001-03 outcomes/status updated; AG-001-07, AG-001-08 added.
