# Capability audit after the account migration (2026-12-11)

Status: record
Owner: CEO

Phase A of the owner's [permanent operating instruction](../../prompts/OPERATING-INSTRUCTION-2026-12-11.md). Audited 2026-12-11 15:41–16:10 UTC by the CEO session of the project thread "Restore the AutoCommerce dev organisation" (Claude Opus 5.5, model id `claude-opus-5-5`, running as a Claude Code cloud session). Every "verified" line names the check that was actually run. Capability classes (not to be confused with the seven evidence classes of SCHEMA.md) are the owner's six: available and verified, available but not yet verified, requires authentication, requires owner connection, unavailable, unknown.

## Results
| Capability | Class | Evidence |
|---|---|---|
| GitHub repository `nicklasdiener009-debug/autocommerce-ai` | Available and verified | Attached with push access; shallow clone of `main` at `8838100` (15:41 UTC; `main` has moved since) |
| Current `main`, previous commits | Available and verified | `git log`; deeper history by bounded `git fetch --depth=N` |
| Pull requests (read, create, update, merge) | Available and verified | `gh api repos/.../pulls` listed PRs 56–86; this restoration opened its own PR (see report). Only `gh api` REST works; GraphQL and `gh pr` are refused |
| GitHub Actions results | Available and verified | `gh api .../commits/<sha>/check-runs` read 8 green checks on PR 85 head `4a4964a`. Re-running checks: only failed jobs, through the REST endpoint |
| Pushing `.github/workflows` changes | Available and verified | Pushed earlier today by another thread (memory note) and by this restoration (CI step) |
| Branch protection | Unavailable | GitHub Free plan (D-011); D-019 is enforced by process only |
| Local filesystem and terminal | Available and verified | Bash in the cloud container: Python 3.11/3.12/3.13, Node 22 (Node 26 tarball installs from nodejs.org), git, gh |
| Project files `/mnt/project-files/` | Available and verified | Shared by all threads of this project; network mount |
| Owner's Mac (folders) | Available but not yet verified | Device linked to this thread at 15:41 UTC; folder tools present, no folder used yet |
| Owner's Mac (Remote Control session, local CLI, Orca, Herdr) | Requires owner connection | `start_remote_control` exists and asks the owner for approval each time; Orca and Herdr exist only on the Mac |
| Claude Code CLI inside the container | Requires authentication | `claude` 2.1.345 installed at `/opt/node22/bin/claude`; `claude -p` → "Claude Code isn't signed in inside this container"; `claude auth status` → `loggedIn: false`. Not needed: this session itself is Claude Code |
| Claude Code CLI on the owner's Mac | Unknown | Only reachable through Remote Control; its sign-in from the old account must not be assumed |
| Specialist agent execution (subagents) | Available and verified | Agent tool: AG-RST-01/02/03/04 ran and committed real work (see [acceptance-exercise.md](acceptance-exercise.md)) |
| Concurrent subagents | Available and verified | AG-RST-01 and AG-RST-02 started in one call and overlapped (commits 15:46:22 and 15:46:46 UTC); the revision pair overlapped too |
| Concurrent cloud threads | Available and verified | Five other threads of this project ran in parallel today, each a separate Claude Code session with its own clone and branch; only the coordinator starts threads |
| Built-in worktree isolation for subagents (`isolation: worktree`) | Unavailable | (in this permission mode) Refused: "Permission to use Agent with isolation:* has been denied". Workaround verified: the CEO creates worktrees with `git worktree add` and confines each agent to one |
| Independent model selection | Available and verified | Implementers ran on `sonnet`, the reviewer on `opus`, the clerk on `haiku` (Agent tool `model` parameter). The exact model version behind each alias is not reported back |
| Claude Artifacts (create, publish, republish) | Available and verified | Checklist page published: slug `3e5499f4-7369-463b-9b5a-3d303b977181` |
| Persistent artifact storage (`db`) | Available and verified | `db` capability declared; rows written with `db_write` and read back |
| Button that reaches the CEO session | Available and verified | (for this session) `comments.sendToClaude` from the page; publishing armed a wake for this session (`wake: armed`). End-to-end test result in [the restoration report](RESTORATION-REPORT.md) |
| Previous account's artifacts and their databases | Unavailable | `get_artifact G7eAEtKYfh8Eo61uz9NxM5` (old master checklist) → not found. All old checklist statuses are lost; page sources survive in `docs/org/checklist/` |
| Scheduled tasks | Available and verified | (deliberately unused (class: owner rule)) Not used for UPDATE STATUS (owner rule 23.1) |
| Project memory | Available and verified | Read 4 notes at session start |
| Claude Docs connector | Available but not yet verified | Tools listed; not needed for this work |
| Built-in browser on the owner's Mac | Available but not yet verified | Tools listed; would drive the owner's own signed-in profile |
| Web search | Available but not yet verified | Not needed |
| Spending (paid APIs, infrastructure, ads) | Unavailable | (by rule) €0 budget until first revenue (D-014); nothing was bought |

## What changed against the previous account
- The previous organisation's UPDATE STATUS (page v3) used the same `comments.sendToClaude` mechanism ([update-status.md](../../procedures/update-status.md)). It still exists, but each checklist page now wakes only the session that published or watches it; a new CEO session must call `watch` on the page.
- The old account also ran Claude Code workers on the owner's Mac with Orca and Herdr (CLAUDE.md "Routing"). Those stay available only through a Remote Control session the owner approves.
- Concurrency now has two real layers: project threads (separate sessions, started by the coordinator) and subagents inside a thread. CLAUDE.md's "hard maximum of 3–5 concurrent local workers" was written for the Mac; D-036 replaces it for cloud work.

## Change log
- 2026-12-11 Created (organisation restoration, RST-A07).
