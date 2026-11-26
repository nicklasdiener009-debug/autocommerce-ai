# Git and workspace coordination

Status: authoritative
Owner: CEO

Current state (2026-11-26): remote repository `nicklasdiener009-debug/autocommerce-ai` (private, GitHub Free). Branch protection is unavailable on this plan, so "main is protected" below is a process rule (D-011). Branch, commit and PR details: [../../engineering/git-workflow.md](../../engineering/git-workflow.md).

~~Current state: no remote repository (GitHub not connected). Local git only, inside the ephemeral container; anything to keep is copied to /mnt/project-files.~~ (superseded 2026-11-26)

## Rules (apply from the moment a repo is attached)
- main is protected: changes land only by PR after review and green CI.
- One task = one branch `task/<TASK-ID>-<slug>` and, for parallel agents, one worktree `../wt/<TASK-ID>` (`git worktree add ../wt/T-001 -b task/T-001-x`).
- File ownership: the task brief lists the files/dirs an agent may change. Two concurrent tasks never own the same file. Shared schemas and contracts (registers/contracts.md) are changed only by a CEO/CTO task, never in parallel with tasks that depend on them.
- Merge order follows dependency order; rebase onto main before review.
- Commits: conventional prefix (feat/fix/docs/test/chore), task ID in the message.
- Recovery: never force-push shared branches; tag before risky merges.
- CI: stack-independent checks in `.github/workflows/ci.yml` (PROMPT-001); lint, type check and unit tests follow the approved stack.
- ~~Owner approval needed to create the repository, push the first time~~ (done 2026-11-25), and merge to main (still required).

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: current-state paragraph updated to the attached repo (factual, no rule changed); old text struck.
- 2026-11-26 PROMPT-001 CEO (review fixes): completed approval steps struck (F-04).
