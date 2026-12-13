# AGENTS.md — AutoCommerce AI

Instructions for OpenAI Codex and any other coding agent. The single source of truth is [CLAUDE.md](CLAUDE.md): read all of it before working. It covers the approved stack, current phase, security rules, git workflow, D-019 merge gates, testing commands and the forbidden list, and they apply to every agent equally.

Coordination with Claude follows [CLAUDE.md § Claude–Codex coordination](CLAUDE.md#claudecodex-coordination): read GitHub issue #63 and the live PR heads before editing, keep one writer per branch, post checkpoints with exact SHAs, and edit another agent's branch only after an explicit release.

## Message format and token rules (condensed)
Applies to every agent report. The full spec is the shared agent-message guide in the project files; this is the short version.

- One line per event, `key=value` fields, no prose: `DONE id=B1 sha=abc12345 br=task/B1 gates=unit:ok,tsc:ok,lint:ok,http:skip rep=<report path>`; also `REV` (review verdict), `FAIL id=... why=<5 words> need=<who>`, `Q`, `ASSIGN`, `DEC`.
- A final reply is that one line plus at most two plain sentences. Details and lows go in the report file.
- Briefs are at most 12 lines: id, model, branch and base, files, commands, done-when. A brief names the model; opus is only for money, security, concurrency and data-loss work, sonnet for everything else.
- Read code by section: `grep` and line ranges, never a whole file over 200 lines; `git diff --stat` before a full diff.
- Run gates through `scripts/org/quiet.sh`, targeted tests first (only the touched specs), the full suite once.
- Fresh session per brief; a reused session takes at most 3 briefs. Batch 3 to 5 small items into one brief.
- Reviews are diff-only by an agent that did not write the change, and only for money, security, data-loss and concurrency changes.
- Fake keys and secrets in tests are built by string concatenation, never written as one literal.
- Never push to `main`, never merge without D-019, never spend or go live without the owner.
