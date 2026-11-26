# Git workflow

Status: proposed
Owner: GitHub/DevOps (AG-001-02); owner approval pending (merge of PR #1)

How branches, commits, pull requests and releases work in `nicklasdiener009-debug/autocommerce-ai`. Governing rules: [constitution](../org/02-constitution.md), [git and workspaces](../org/procedures/git-workspaces.md).

## Current repository state (verified by the CEO, 2026-11-26)
- Private repository, owner account, GitHub **Free** plan. Default branch `main`, one commit (README only). One collaborator (the owner, admin).
- **Branch protection and rulesets are NOT available**: the GitHub API answered 403 "Upgrade to GitHub Pro or make this repository public to enable this feature".
- Interim control is therefore a **process rule**: nobody (including the CEO agent) pushes to `main`; all changes arrive by pull request; the owner merges, or the CEO merges only via PR with "Create a merge commit", only when the latest CI (CI and, if triggered, Stack CI) is green on the PR head and the change has had its review and CEO acceptance, never past a failing or weakened check, and it reports each merge to the owner (D-019). Coding agents never merge. This is not technically enforced. See [branch protection plan](#branch-protection-plan).

## Branches
| Branch | Purpose | Who |
|---|---|---|
| `main` | Always releasable, integrated work | Owner merges only |
| `feat/<slug>` | New feature (after stack approval) | Humans/agents |
| `fix/<slug>` | Bug fix | Humans/agents |
| `docs/<slug>` | Documentation only | Humans/agents |
| `chore/<slug>` | Tooling, CI, dependencies | Humans/agents |
| `hotfix/<slug>` | Urgent fix to released `main`; branched from `main`, same PR rules | Humans/agents |
| `task/<TASK-ID>-<slug>` | One organisation task, one worktree `../wt/<TASK-ID>` | Task agent |
| `claude/*` | Integration or session branches used by Claude (e.g. the CEO integration branch) | Claude |

Naming: lowercase, hyphen-separated, ≤ 50 characters, no personal names; task branches always contain the task ID (`task/T-001-02-engineering-foundation`). Only the CEO pushes, and only to `claude/*` or `task/*`; coding agents (C1) never push ([permissions](../org/procedures/security.md)). Delete branches after merge.

## Commits
[Conventional Commits](https://www.conventionalcommits.org/): `<type>(<TASK-ID>): <imperative summary>`; types `feat fix docs test chore ci refactor perf build revert`. Body explains why. Examples: `docs(T-001-02): add git workflow`, `ci(T-001-02): add docs job`. Breaking change: `!` after the type and a `BREAKING CHANGE:` footer. Small, logically complete commits; never commit secrets, generated noise or unrelated changes.

## Pull requests
Every change reaches `main` through a PR using [the template](../../.github/pull_request_template.md).
- One task, one PR; title is a Conventional Commit line.
- Description: summary, task ID, evidence (command output), risk and rollback, approval needs.
- Required before review: `python3 scripts/check_docs.py` and `python3 -m unittest discover -s scripts/tests -v` pass locally; CI green on the PR (CI runs on every PR since 2026-11-26).
- Draft PRs for work in progress. Keep PRs small enough to review in one sitting.

## Review requirements
- Owner (CODEOWNERS) reviews and merges every PR. The author never merges their own PR.
- Reviewer checks acceptance criteria against the diff, not the PR description; security-relevant, auth, money or schema changes need a second independent review (different agent/model) before the owner merges.
- Review findings are hypotheses until reproduced (see [verification](../org/procedures/verification.md)).
- Changes needing owner approval beyond merge (stack, spending, deploys) go to the approvals thread first ([constitution](../org/02-constitution.md)).

## Merge strategy
Recommendation: **squash merge** for task, feat, fix, docs and chore branches.
- Reasoning: one task = one reviewed unit = one commit on `main`; history stays linear and readable; a revert is a single `git revert`; noisy WIP commits disappear; the PR title becomes the Conventional Commit and task ID in history.
- Exception: a long-lived integration branch (e.g. `claude/*` carrying several independent task commits) may use a **merge commit** or rebase-merge so individual task commits and their IDs survive. Decide per PR; state it in the description.
- Before review, rebase or merge `main` into the branch so it is current.

## Conflict resolution
1. Update: `git fetch origin && git rebase origin/main` (private task branches) or merge `main` into shared branches. Never rewrite history of a branch others use.
2. Resolve by understanding both changes; file ownership in task briefs should make conflicts rare. Two tasks never own the same file.
3. Re-run both check commands after resolving. Never resolve by discarding the other side silently.
4. If ownership overlap caused it, report it and let the CEO re-split the tasks.
5. No force push to shared branches; `--force-with-lease` only on your own private task branch, and never on `main`.

## Releases and tags
- Releases are **annotated semantic-version tags** on `main`: `git tag -a vX.Y.Z -m "..."`. Pre-1.0: `v0.MINOR.PATCH`; MINOR for features or milestones, PATCH for fixes.
- Tag before risky merges for recovery (`pre-<change>`), and after each owner-accepted milestone.
- Tags are created and pushed by the owner (or on their explicit approval). Release notes list merged PRs. Deploys are separate and need owner approval ([CI/CD](ci-cd.md)).

## Branch protection plan
**Not available now** (Free plan, private repository). Owner decision D-011 (2026-11-26): stay on Free + private, free options only; this table applies only if that changes. Settings to enable once the owner chooses GitHub Pro or makes the repository public (owner decision, via approvals thread). Until then, none of these is active.

| Setting | Purpose | Available now? | Owner action |
|---|---|---|---|
| Require pull request before merging | No direct pushes to `main` | No (Free + private) | Upgrade to Pro or go public, then enable on `main` |
| Required approvals (suggest 1; see note) | Review before merge | No | Enable; sole owner cannot approve own PR, so use 0 required approvals plus admin-merge, or add a second reviewer |
| Require review from Code Owners | Owner sees every change | No | Enable (CODEOWNERS exists) |
| Dismiss stale approvals on new commits | Approval matches final diff | No | Enable |
| Require status checks: `docs`, `tooling-tests`, `workflow-lint` | Green CI before merge | No | Check names exist since the first CI run (PR #1, 2026-11-26); enable if protection becomes available |
| Require branches up to date before merging | Tested against current `main` | No | Enable |
| Require conversation resolution | No open review threads | No | Enable |
| Require linear history | Matches squash/rebase strategy | No | Enable only if integration branches are squash-merged too; PR #1 uses a merge commit to keep task commits |
| Block force pushes | Protect history | No | Enable |
| Block branch deletion of `main` | Protect `main` | No | Enable |
| Include administrators | Rules also bind the owner | No | Owner decision (recommended on, once a second reviewer exists) |
| Require signed commits | Authenticity | No | Optional; needs commit signing set up |
| Rulesets (alternative to classic protection) | Same controls, org-style | No (403) | Optional; same plan requirement |
| Merge queue | Serialised merges | No | Not needed at this size |

## Coverage
| Requirement | Heading |
|---|---|
| Branch types and naming | Branches |
| Commit convention with task ID | Commits |
| PR and review requirements | Pull requests; Review requirements |
| Merge strategy and reasoning | Merge strategy |
| Conflict resolution | Conflict resolution |
| Release/tag policy | Releases and tags |
| Branch protection plan and interim control | Current repository state; Branch protection plan |

## Change log
- 2026-11-26 PROMPT-001 CEO (review fixes): approval claim removed, push rule clarified, CI state, D-011, linear-history condition.
- 2026-11-26 CEO: merge rule updated for D-019 (owner's standing merge permission for the CEO, with conditions).
