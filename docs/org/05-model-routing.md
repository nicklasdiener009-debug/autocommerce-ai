# Model, effort and tool routing

Status: authoritative
Owner: CEO

Available models (Anthropic only): haiku (fast, cheap), sonnet (strong coding, mid cost), opus (high reasoning), fable (most capable, most expensive). The CEO thread runs on opus.

Applied under the owner's [token and compute efficiency policy](07-token-efficiency-policy.md) (D-023).

## Routing table
| Task | Agent kind | Model | Effort | Review |
|---|---|---|---|---|
| Simple file changes (trivial edit, formatting, file moves) | CEO directly or haiku subagent | haiku | low | CEO check |
| Documentation, summaries | subagent | haiku or sonnet | low/medium | CEO check |
| Well-defined feature, multi-file | Claude Code CLI in own worktree, or sonnet subagent | sonnet | medium | different-model reviewer |
| Frontend UI | sonnet subagent / CLI | sonnet | medium | reviewer + visual check |
| Database / API design | opus subagent (CTO role) | opus | high | CEO + CTO |
| Complex debugging | opus subagent or CLI | opus | high | tests prove the fix |
| Security review | opus subagent, read-only | opus | high | CEO verifies each finding |
| Architecture decision | opus (CTO), fable only for owner-level irreversible choices | opus/fable | high | owner approval if material |
| Independent code review | read-only subagent | a model different from the implementer | medium | CEO verifies findings |
| Research | Explore/general-purpose subagent | sonnet | medium | sources cited |

Escalate one tier after a failed revision; drop one tier when a task class has passed first review 3 times in a row (registers/agents.md performance column).

## When to use Claude Code CLI (terminal agent)
Use for multi-file repo work, exploration, refactors, test writing, reviews that must run commands, and parallel work in separate worktrees. Do not use for one-line edits or pure prose. Always check `claude --version` and a one-line `claude -p` call first; if it fails, record why (not installed, not authenticated, permissions, usage limits) and fall back to subagents.

Standard invocation (least privilege, no unattended dangerous tools):
```
cd <worktree> && claude -p "$(cat brief.md)" --model sonnet \
  --allowedTools "Read,Edit,Write,Glob,Grep,Bash(python3 *),Bash(git status*),Bash(git diff*)" \
  --output-format json > report.json
```
Never pass --dangerously-skip-permissions. For a revision, resume the same CLI session so it keeps its context: `claude -p "$(cat revision.md)" --resume <session_id from the JSON output> ...` (used in T-000-01). The JSON output carries cost and token usage; record them.

## Context rules
- Briefs reference files by path; never paste the project history.
- Keep a project summary (registers/architecture.md) short and current.
- At ~70% of an agent's context, ask for a handover summary (procedures/failure-recovery.md).

## Usage tracking
Record per agent in registers/agents.md: model, tokens and duration when the tool reports them, revisions, outcome. Write "n/a" when not reported. Never estimate silently.
## Collaboration rules for engineering work (PROMPT-001 §6.3)
| Situation | Use | Isolation |
|---|---|---|
| Multi-file repo change with clear brief | Claude Code CLI as implementer (sonnet), own worktree + task branch | Real git isolation; filesystem shared (instruction-enforced paths, CEO checks the diff) |
| Review that must run commands | Claude Code CLI or subagent as reviewer, read-only tools list | Read-only by `--allowedTools`; never the implementer's session |
| Independent review of important work | A different model from the implementer (e.g. opus or haiku reviewing sonnet), fresh context | Fresh context; same vendor (D-004) |
| Architecture, stack, security | Specialist: CTO or security role on opus, high effort; long or owner-visible work as its own project thread | Own thread = own container and branch |
| Independent parallel work | Several CLI agents or threads, one worktree/branch each, disjoint file ownership written in a contract | Worktrees and branches; no shared files |
Headless CLI limits observed in PROMPT-001: `--allowedTools` patterns do not match compound shell commands, so agents must run single commands (or the CEO runs git for them). Never use `--dangerously-skip-permissions`.

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: added collaboration rules (§6.3) and the observed CLI permission limit.
- 2026-11-27 PROMPT-002 CEO: link to the token efficiency policy (D-023).
