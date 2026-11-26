# Failure recovery and handovers

Status: authoritative
Owner: CEO

- Agent crash / incomplete report: keep its worktree and partial files; inspect git status/diff; record state in registers/tasks.md; relaunch with a brief that includes the partial-state summary, or resume with SendMessage.
- Context near limit: ask the agent for a handover (done, in progress, decisions, files, next steps) saved to reports/<prompt>/<agent>-handover.md; start a fresh agent with it.
- Failed tests: REVISION REQUIRED with failing output.
- Git conflict: CEO resolves or assigns the owning agent; never auto-resolve shared files.
- Unavailable model: route one tier up or down per 05-model-routing.md; record it.
- Budget/usage limits hit: stop new agents, report to owner.
- Container loss: all authoritative state is in /mnt/project-files, artifact db and memory; work in local worktrees is copied out before each agent closes.

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
