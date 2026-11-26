# Environment audit (PROMPT-000, 2026-11-25)

Status: record
Owner: CEO

Every line below was checked by a command or tool call in this session unless marked GUESS.

## Facts observed
- Runtime: cloud Claude Code session (claude-code-remote), Linux container, 4 CPU. Container is ephemeral; anything not in /mnt/project-files, project memory, an artifact or a pushed repo is lost.
- This thread session: model claude-opus-5-5 (1M context), effort medium, permission mode auto (get_session).
- Claude Code CLI 2.1.332 is installed at /opt/node22/bin/claude and authenticated: `claude -p "reply with OK" --model haiku` returned OK.
- git 2.43 installed. gh CLI installed but its token is invalid; list_repos says no GitHub account is linked. No repository is attached to the project.
- /mnt/project-files/ is a shared persistent folder for every thread in the project (was empty).
- Project memory folder exists (shared with the coordinator).
- Scheduled tasks can be created; a poke-only task bound to this session was created (trig_01943uxKNkDFXBjQt7dAMeSN) for UPDATE STATUS.
- Artifacts can be published with a shared database (db), viewer identity (user), and connector calls (mcp).

## Capability matrix
Legend: N = native, I = through an integration or extra tool, B = buildable in the project, U = unavailable now.

| Capability | Class | How, and limits |
|---|---|---|
| Create independent AI agents | N | (a) Project threads: separate Claude Code sessions, started only by the coordinator; a thread asks via message_coordinator. (b) In-session subagents (Agent tool): own context window, run in background, report back. (c) Headless Claude Code CLI `claude -p` processes in the container. |
| Separate conversations / threads | N | Threads are visible to the owner; subagents are not visible as threads, only through the CEO's reports. |
| Different model per agent | N | Agent tool `model`: haiku, sonnet, opus, fable. CLI `--model`. Coordinator picks model per thread. Only Anthropic models; no OpenAI/Gemini etc. (U). |
| Reasoning effort per agent | N | Agent tool `effort`, CLI settings, coordinator per thread. Used only as 05-model-routing.md prescribes. |
| Run agents simultaneously | N | Several background subagents and CLI processes at once; separate threads run in parallel. |
| Independent working contexts | N | Each subagent / CLI process / thread starts with an empty context; it sees only its brief. |
| Restrict agents to files/folders | I/B | Briefs name files; CLI supports --allowedTools / --disallowedTools / --add-dir; git worktrees separate checkouts. Hard sandboxing between subagents in one container is NOT available (U): they share the filesystem. |
| Terminal and dev tools for agents | N | Subagents and CLI have Bash, Read, Edit, etc. |
| Isolated git branches / worktrees | N (local) / U (remote) | Local git and worktrees work. Remote branches, PRs and CI need a GitHub repo attached (owner action). |
| Monitor progress | N (event) | Background agents notify on completion; list_threads shows thread state. No live streaming of subagent work. |
| Completion reports | N/B | Subagent final message = report, required to follow templates/completion-report.md; saved to reports/. |
| Pass information between agents | N/B | CEO relays (SendMessage to a running subagent, message_thread between threads), shared files in /mnt/project-files. |
| Stop / archive / resume | N | TaskStop for background agents; SendMessage resumes a finished subagent with its context; threads can be resolved/reopened; sessions archived. |
| Central task system | B | registers/tasks.md + checklist db; native TaskCreate list exists per session but is not persistent across threads, so not authoritative. |
| Persistent state between sessions | N | /mnt/project-files, project memory, artifact db, scheduled tasks. |
| Event-driven updates | N (partial) | Agent completion events, PR activity subscriptions (needs GitHub), artifact comment wakes, scheduled task wakes. |
| Token / cost metrics | I (partial) | Subagent results report token usage and duration when the tool returns them; session context usage via get_session. Dollar cost per agent: U. |
| CI pipeline | U now / B later | Needs a GitHub repo (owner adds it in Project settings). |

## What the owner must enable for the full design
1. Connect GitHub and attach an AutoCommerce repository (Project settings > resources) to get remote branches, PRs, CI and PR event monitoring.
2. Optional: other model vendors are not reachable; the organisation uses Anthropic models only. No extra subscription is required for PROMPT-000.

## Honesty notes
- Subagents are genuinely separate model calls with their own contexts, but they run inside the CEO's session and container. They are not visible to the owner as separate chats.
- Org-chart roles (CTO, specialists) are role briefs given to these agents; there is no standing always-on agent per role. Agents exist only while they work (see 03-organisation.md).

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
