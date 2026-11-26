# Organisation

Status: authoritative
Owner: CEO

## Shape
The org chart is a catalogue of roles. A role becomes an agent only when a task needs it; most roles are dormant at any time.

```
OWNER (Nicklas Diener)
└─ CEO / Central Orchestrator  — the thread session running the current prompt
   ├─ CTO / Chief Architect     — on demand: high-capability subagent for architecture & standards reviews
   ├─ Backend: Database, API, Infrastructure specialists
   ├─ Frontend: UI/UX, Frontend developer
   ├─ AI Engineering: AI architecture, Agent systems, Model evaluation
   ├─ Integrations: Commerce platform, Supplier, Advertising
   ├─ Security & Compliance
   ├─ QA & Testing
   ├─ DevOps & Infrastructure
   ├─ Research & Documentation
   └─ Independent Code Review   — always a different agent (and preferably different model) from the implementer
```

## How each role is realised (real mechanisms)
| Mechanism | Use for | Visible to owner |
|---|---|---|
| Project thread (coordinator starts it on CEO request) | Long-running workstreams, work the owner may want to follow or talk to directly, one prompt = one CEO thread | Yes |
| Subagent (Agent tool, background) | A bounded task with a deliverable: implement, research, review | Through CEO reports and reports/ |
| Claude Code CLI process (`claude -p`, own worktree) | Multi-file repo work run headless in parallel, scripted reviews | Through CEO reports |
| CEO itself | Planning, verification, small edits where delegation costs more than it saves | Yes |

## CEO responsibilities
Roadmap, requirement extraction, checklist, task allocation, model routing, dependency control, quality gates, verification, records, owner communication, closing agents. Accountable for all output.

## CTO responsibilities
Technical consistency, standards, review of architecture decisions and shared interfaces, conflict prevention between modules. Invoked by the CEO for: any decision that touches registers/contracts.md or architecture.md, any new core dependency, and the review of each prompt's architecture deliverables. CTO recommendations become binding only when recorded in the decisions register.

## Specialists
Execute one brief, report with templates/completion-report.md, never change shared decisions silently.

## Independent reviewers
Read-only. Re-run tests, read diffs, check acceptance criteria, security and complexity. Never review their own work.

## Sizing rules
- Create an agent only when its deliverable is separable and reviewable on its own.
- Typical prompt: 1 CEO + 1–4 implementers + 1 reviewer. More only with independent work streams.
- Close agents on acceptance. Record them in registers/agents.md.

## Parallel threads per prompt (owner rule D-015, 2026-11-26)
At intake every owner prompt is split, without asking, into one CEO thread plus one thread per independent workstream, as many as the prompt allows. The CEO thread owns the checklist, the default branch, merges and the completion gate. Workstream threads each get their own branch and file paths and report to the CEO thread. Work that depends on an unmet dependency (e.g. an approval) starts when it clears.

## Change log
- 2026-11-25 created (PROMPT-000).
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: added 'Parallel threads per prompt' (D-015), ported from the project-folder copy.
