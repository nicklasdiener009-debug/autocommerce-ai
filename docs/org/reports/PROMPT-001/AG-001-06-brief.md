# Agent brief — AG-001-06 (Claude Code workflow validation)
Prompt: PROMPT-001 · Task: T-001-06 · Model: haiku · Effort: low · Permission level: C1

## Objective and context
PROMPT-001 §6.2 asks for proof that Claude Code can work in this repository the intended way. You are that test. Your working directory is the worktree /home/user/wt/T-001-06 on branch task/T-001-06-claude-code-validation.

## Task (do each step, record evidence for each)
1. Inspect the repository (list top-level files).
2. Read CLAUDE.md and follow it.
3. Describe the repository structure in 3–5 lines from what you read.
4. Confirm the current branch with `git branch --show-current` (must not be main).
5. Make ONE harmless documentation change: in docs/engineering/local-development.md add a line to its "## Change log" section (create the section at the end if missing) reading "- 2026-11-26 Claude Code workflow validation (T-001-06): no content change." Nothing else.
6. Run the checks CLAUDE.md names (both commands) and report the real output tails. The docs check may report docs/architecture files as missing; that is known and expected; report it, do not fix it.
7. Commit the change with a Conventional Commit message containing T-001-06 (single commands: `git add docs/engineering/local-development.md` then `git commit -m "..."`). Do not push.
8. Show `git status --short` (must be empty) and `git log --oneline -1`.

## Must not modify
Anything other than that one line in docs/engineering/local-development.md.

## Rules
Run every shell command as ONE simple command (no &&, no pipes, no cd). No push, no network, no secrets.

## Report
End with the 14-item completion report from docs/org/templates/completion-report.md, with one evidence line per step 1–8.
