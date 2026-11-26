# Decision register

Status: authoritative
Owner: CEO

| ID | Date | Decision | Reason | Alternatives | Consequences | Owner | Approval to change |
|---|---|---|---|---|---|---|---|
| D-001 | 2026-11-25 | Constitution and approval matrix (02-constitution.md) | Owner requires clear escalation rules | none | Changes need owner approval | Owner/CEO | Owner |
| D-002 | 2026-11-25 | ~~superseded by D-012~~ Authoritative store: org docs in /mnt/project-files/autocommerce/org, statuses in the prompt checklist db | Persistent, shared by all threads, readable by Claude and owner | project memory only (too small, not structured); a repo (none attached) | Move docs into the repo once attached, keep the same rules | CEO | CEO, inform owner |
| D-003 | 2026-11-25 | Agents are created per task (subagents, Claude Code CLI, or threads); no standing per-role agents | Avoid idle cost and fake activity | always-on role threads | Org chart is a role catalogue | CEO | CEO |
| D-004 | 2026-11-25 | Anthropic models only, routed per 05-model-routing.md | Only models reachable here | external vendors | Reviewer diversity is by model tier and fresh context, not vendor | CEO | CEO |
| D-005 | 2026-11-25 | UPDATE STATUS = page fires a poke-only scheduled task bound to the CEO session + queues a request doc | Only mechanism that lets a button start real CEO work | client-side refresh (not real), Claude sample call from the page (cannot see files) | Needs the viewer's Claude Code Remote connector; fallback is a queued request | CEO | CEO |
| D-006 | 2026-11-25 | PROMPT-000 organisation approved as the permanent management system | Passed acceptance test | request changes | PROMPT-001 may start; code waits for repo | Owner | Owner |
| D-007 | 2026-11-26 | All owner approvals are collected in one dedicated approvals thread | Owner request | decision cards in each prompt thread | Prompt threads route approval asks via the coordinator/approvals thread | Owner | Owner |
| D-008 | 2026-11-26 | Standing owner authorisation to open, close, expand and link threads freely | Owner message in PROMPT-000 thread | ask each time | No approval needed for thread management | Owner | Owner |
| D-009 | 2026-11-26 | Owner allows as many agents/threads/sessions as is efficient | Owner message | ask per agent | CEO sizes the team by efficiency (05-model-routing.md) without asking | Owner | Owner |
| D-010 | 2026-11-26 | Technology stack APPROVED: free Medusa stack (TypeScript monorepo, Medusa v2, one Next.js storefront app, self-hosted Postgres/Redis, Cloudflare free, Stripe, Claude behind an AI gate with $0 budget until set, free tiers only), per docs/architecture/adr/ADR-0001-technology-stack.md | Owner tapped "Approve free Medusa stack" on the approvals card, 00:35:36 UTC | own NestJS backend; paid Render hosting and Shopify left out (free-only rule) | Unlocks verification spike, monorepo, dev environment, stack CI; NOT product features. Open owner questions: AI budget, first countries/currencies, free self-managed server for first live store, customer accounts | Owner | Owner |
| D-013 | 2026-11-26 | Architecture style APPROVED: modular monolith on Medusa v2 (ADR-0002); blueprint details stay proposed | Same owner decision card (gate 2) | service-oriented / microservices | Module boundaries per initial-system-blueprint.md; splitting services needs a new decision | Owner | Owner |
| D-011 | 2026-11-26 | GitHub stays Free + private; no branch protection (unavailable on that plan); main protected by process rule: only the owner merges, agents never push to main. Standing rule: only free options. | Owner choice on approvals card P1-01 (00:27 UTC), option C | (A) GitHub Pro, (B) public repo | Required checks not enforced; owner merges only with green CI; revisit if plan or visibility changes | Owner | Owner |
| D-012 | 2026-11-26 | Repository docs/org/ becomes the authoritative organisation store once PR #1 merges to main; /mnt/project-files/autocommerce/org becomes a frozen copy until the owner approves its retirement | Fulfils D-002 consequence ("move docs into the repo once attached, keep the same rules") | keep project folder authoritative | Agents and CLAUDE.md reference docs/org; changes go through PRs | CEO, inform owner | Owner (retirement of the old copy) |
| D-014 | 2026-11-26 | Stack open questions, decided by the approvals thread under owner delegation ("you decide what you think is the best"): runtime AI budget $0 until first revenue; first market NL + DE in EUR (EU VAT, GDPR); first live store on the free Oracle server with daily backups to R2; separate customer accounts per store | Owner delegated the four questions, 00:36 UTC | per stack-decision-summary.md | Constrains the verification spike and later product prompts | Owner (delegated) | Owner |
| D-015 | 2026-11-26 | Every owner prompt is split automatically into as many parallel threads as there are independent workstreams; the CEO thread owns the checklist, merges and the completion gate | Owner message 00:37 UTC: "always automatically split prompts in as many threads possible so it gets done faster" | single CEO thread + subagents | Each workstream thread gets its own branch and file paths and reports to the CEO thread. (The coordinator first wrote this as "D-010" in the frozen project-folder copy; renumbered here because D-010 is the stack decision.) | Owner | Owner |

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: added D-010, D-011, D-012.
- 2026-11-26 PROMPT-001 CEO (review fixes): D-002 marked superseded by D-012 (F-04).
- 2026-11-26 PROMPT-001 CEO: D-010 approved, D-013 added.
- 2026-11-26 PROMPT-001 CEO: D-014 added.
- 2026-11-26 PROMPT-001 CEO: D-015 ported from the frozen project-folder copy (ID collision resolved).
