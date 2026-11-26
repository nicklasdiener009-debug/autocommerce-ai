# Permissions and security

Status: authoritative
Owner: CEO

| Level | May | May not |
|---|---|---|
| R0 Research | Read approved files, web search | Write files, run state-changing commands |
| R1 Review | Read code, run tests read-only | Edit files, push |
| C1 Coding | Edit files inside its assigned worktree/paths, run tests | Touch other paths, push, network writes |
| I1 Infrastructure | Edit config in assigned paths; dry-run deploy | Real deploy, secrets access without approval |
| F0 Financial/Ads | Prepare proposals | Spend any money |

Enforcement: briefs state the level; Claude Code CLI runs with an --allowedTools list matching the level; subagents for review get "read-only" in the brief and their output is checked. Limitation: subagents share the container filesystem, so path limits for subagents are instruction-enforced, then verified by `git status`/diff in their worktree.

## Forbidden without explicit owner approval
Production deploys, deleting production or project data, purchases, ad spend, exposing private information, irreversible operations, changing ownership or security rules, creating repos, pushing, sending messages outside the project.

## Secrets
Never in prompts, files here, artifacts, memory or logs. Use environment secrets of the cloud environment when needed; reference them by name only.

## Audit log
Important actions go to registers/audit-log.md: time (UTC), actor, action, target, approval reference.

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
