# Git and workspace coordination

Status: authoritative
Owner: CEO

Current state: no remote repository (GitHub not connected). Local git only, inside the ephemeral container; anything to keep is copied to /mnt/project-files.

## Rules (apply from the moment a repo is attached)
- main is protected: changes land only by PR after review and green CI.
- One task = one branch `task/<TASK-ID>-<slug>` and, for parallel agents, one worktree `../wt/<TASK-ID>` (`git worktree add ../wt/T-001 -b task/T-001-x`).
- File ownership: the task brief lists the files/dirs an agent may change. Two concurrent tasks never own the same file. Shared schemas and contracts (registers/contracts.md) are changed only by a CEO/CTO task, never in parallel with tasks that depend on them.
- Merge order follows dependency order; rebase onto main before review.
- Commits: conventional prefix (feat/fix/docs/test/chore), task ID in the message.
- Recovery: never force-push shared branches; tag before risky merges.
- CI (to be set up in PROMPT-001): lint, type check, unit tests on every PR.
- Owner approval needed to create the repository, push the first time, and merge to main.

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
