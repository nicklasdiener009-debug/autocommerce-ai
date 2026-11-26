# PROMPT-001 project foundation audit
Status: authoritative
Owner: CEO (PROMPT-001 thread)

Audit date: 2026-11-26, 00:17–00:22 UTC. Every finding below was observed by a command or tool call in the PROMPT-001 CEO session unless marked GUESS. Capability classes follow [01-environment-audit.md](01-environment-audit.md): N native, I integration, B buildable, U unavailable or permission-restricted.

## 1. Repository state (initial)
| Item | Finding | Evidence |
|---|---|---|
| Name / remote | `nicklasdiener009-debug/autocommerce-ai`, origin `https://github.com/nicklasdiener009-debug/autocommerce-ai` | `git remote -v` |
| Visibility | private | GitHub API `GET /repos/...` → `"visibility":"private"` |
| Created | 2026-11-25 23:08:31 UTC, last push 23:08:33 UTC | same call |
| Default branch | `main` | same call |
| Branches | `main`, `claude/project-thread-lpughg` (session branch, same commit) | `git branch -a` after `git fetch --all --tags` |
| Tags | none | `git tag` |
| History | 1 commit `32be242 Initial commit` | `git log --all --oneline` |
| Files | `README.md` only (17 bytes: `# autocommerce-ai`) | `ls -la`, `cat README.md` |
| Workflows | none | GitHub MCP `actions_list list_workflows` → `total_count: 0` |
| Issues / PRs | none | GitHub MCP `list_issues`, `list_pull_requests state=all` → empty |
| Collaborators | 1: `nicklasdiener009-debug` (admin) | GitHub MCP `list_repository_collaborators` |
| Our permissions | admin, maintain, push, triage, pull | GitHub API `permissions` field |
| Branch protection | **unavailable**: HTTP 403 "Upgrade to GitHub Pro or make this repository public to enable this feature." | `GET /repos/.../branches/main/protection` |
| Rulesets | **unavailable**: same HTTP 403 | `GET /repos/.../rulesets` |
| security_and_analysis | `null` (no Advanced Security features reported) | repo API |
| Merge settings | merge commit, squash and rebase all allowed; delete branch on merge off; wiki off; issues on | repo API |
| Dependency manifests / config | none | `ls -la` |
| Integrations / webhooks / Actions permissions | not inspectable: the session's GitHub proxy returns 403 "not permitted through this proxy" for `/hooks`, `/actions/permissions`, `/vulnerability-alerts`, `/automated-security-fixes` | API calls; limitation, not a finding about the repo |

Conclusion: the repository is genuinely empty apart from the one-line README. Nothing to preserve beyond `README.md` (its title is kept).

## 2. Environment state
| Capability | Class | Evidence / limit |
|---|---|---|
| Git | N | git 2.43.0 |
| GitHub read/write (contents, branches, PRs, issues) | I | GitHub MCP tools authenticated as `nicklasdiener009-debug`; push access to non-default branches. Session rule: push only to `claude/project-thread-lpughg` without explicit permission. |
| `gh` CLI | U (except search) | `gh auth status` → token invalid; session policy allows `gh` for search only. Some read-only REST calls above were answered through the proxy; no settings writes were attempted. |
| Repository settings management (protection, rulesets, security features, Actions permissions) | U | No MCP tool for settings; plan (Free + private) blocks protection/rulesets; proxy blocks the settings paths. Owner action required (see §5). |
| Claude Code CLI | N | `/opt/node22/bin/claude` 2.1.332; `claude -p "reply with OK" --model haiku` → `OK` |
| Claude Code auth and permissions | N | headless runs work; least privilege via `--allowedTools`; `--dangerously-skip-permissions` never used |
| Terminal execution | N | Bash in container, Linux, ephemeral |
| Separate git worktrees | N (local) | `git worktree add ../wt/T-001-0{1,2,3}` succeeded |
| Independent agent sessions | N | (a) headless `claude -p` processes per worktree, (b) Agent tool subagents, (c) project threads via the coordinator (thread "Evaluate the AutoCommerce technology stack" started 00:20 UTC) |
| File creation / modification | N | repo checkout, `/mnt/project-files` |
| Automated testing | N | Python 3.13.18 stdlib `unittest`; node 22.23.5, npm, pnpm, uv, docker binaries present (docker daemon not tested) |
| GitHub Actions | I | Available on private repos on Free (included minutes, GUESS on exact quota until checked against GitHub docs by the CI task). Not run yet. |
| Package managers | N | npm, pnpm, uv present |
| Models / reasoning levels | N | haiku, sonnet, opus, fable via Agent tool and CLI `--model`; effort low…max. This session: opus, effort medium. |
| Artifact checklist with db | N | PROMPT-000 checklist db readable via ArtifactData |
| Scheduled-task wake | N | new poke-only task `trig_01Vwg3H7TEaNNLXVgS4Lsdx4` bound to this session |

## 3. Existing configuration
None in the repository. Organisation configuration exists only in `/mnt/project-files/autocommerce/org/` (PROMPT-000), being migrated to `docs/org/` by T-001-01.

## 4. Missing configuration
CLAUDE.md, .gitignore, .editorconfig, .gitattributes, PR/issue templates, CODEOWNERS, Dependabot config, CI workflows, docs validation, engineering/security/architecture docs, branch protection, security features, approved stack, dev environment.

## 5. Permission limitations and owner actions
| Limitation | Effect | Owner action |
|---|---|---|
| Private repo on GitHub Free | No branch protection, no rulesets; main can be pushed to directly by anyone with write access (only the owner and this integration) | Decide: upgrade to GitHub Pro (paid, per user per month) **or** make the repo public **or** accept interim process-only protection. Sent to the approvals thread. |
| Secret scanning / push protection / code scanning on private repos | Need paid GitHub Advanced Security products | Owner decision; interim: CI-free local discipline, .gitignore for env files, reviewer checks |
| Settings API blocked from the session | Claude cannot apply or verify settings itself | Owner applies the settings in GitHub UI from the table in docs/engineering/git-workflow.md; CEO verifies via PR behaviour |
| Merge to main | Constitution: owner approval | Owner merges PRs |

## 6. UPDATE STATUS button — known issue
PROMPT-000 `reconcile_requests` show two owner presses (23:13:13 and 23:13:19 UTC) with `woken:false, wake_error:"wake: tool_error"`; the CEO's own `fire_trigger` call of the same task succeeded at 23:00:38. The page recorded only the error code, so the root cause is unknown. Design fix for PROMPT-001: (1) the queued request document is the primary record and is processed at the start of every CEO turn; (2) the page records the full error message; (3) the page tells the owner plainly that the queue worked and that typing "update status" in the thread wakes the CEO at once; (4) a new task bound to the PROMPT-001 session.

## 7. Risks (new, see registers/risks.md)
R-006 no enforced branch protection; R-007 no secret scanning on private repo; R-008 GitHub settings cannot be verified from the session; R-009 stack decision delays CI/dev env; R-010 headless CLI agents blocked by permission prompts; R-011 free Actions minutes; shared container filesystem stays R-002.

## 8. Recommended implementation order
1. Migrate org docs (T-001-01) and stack-neutral engineering docs, CLAUDE.md, CI (T-001-02) in parallel worktrees; stack evaluation in its own thread (T-001-03).
2. Integrate on `claude/project-thread-lpughg`, open one PR to `main`, run CI there (first real CI run).
3. Independent review + security review; fix.
4. Owner decisions: stack, branch-protection plan, merge.
5. After stack approval: project skeleton, dev environment, stack CI, required checks.

## Change log
- 2026-11-26 Created (PROMPT-001 CEO).
- 2026-11-26 PROMPT-001 CEO (review fixes): risk IDs in §7 corrected (F-06).
