---
name: project-memory
description: Save and recall what a future AutoCommerce session needs. Use when starting or resuming a feature, after an owner decision, when a non-obvious problem is solved, and before ending or handing off work.
---

# Project memory

## Recall
1. Read the active plan in `.planning/<plan-id>/` if there is one.
2. Read `docs/org/registers/decisions.md` for anything touching the task, then `git log --oneline -20` and open PRs (`gh pr list`).
3. Check each recalled fact against the current code before relying on it.

## Save
| What | Where |
|---|---|
| Owner decision | `docs/org/registers/decisions.md`, by the lead, through a PR |
| Progress, findings, failed attempts in this feature | `.planning/<plan-id>/` (local, git-ignored) |
| Lasting engineering fact | The existing document for that topic under `docs/` |
| Owner preference or pointer not tied to the code | Claude Code's built-in memory |

Write the fact, why it matters and the evidence (commit, command or PR). Update an existing entry rather than adding a second one.

Never save secrets, `.env` values, customer or personal data, raw logs, or guesses written as facts.
