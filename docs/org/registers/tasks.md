# Task registry

Status: authoritative
Owner: CEO

| Task | Prompt | Description | Pri | Business imp. | Tech risk | Effort | Agent | Depends on | Acceptance | Status | Review |
|---|---|---|---|---|---|---|---|---|---|---|---|
| T-000-01 | PROMPT-000 | Demo: scripts/org/checklist_progress.py (progress metrics for checklists) | P2 | Low (demo, reused by UPDATE STATUS) | Low | S | AG-000-01 impl (Claude Code CLI, sonnet), AG-000-02 review (subagent, haiku) | R-010,R-012,R-028,R-031 | Spec in reports/PROMPT-000/AG-000-01-brief.md + CEO held-out tests | ACCEPTED (VERIFIED) | Rev 1 after AG-000-02 + CEO findings; 23 agent tests + 14 CEO held-out tests pass |
| T-001-01 | PROMPT-001 | Migrate org docs to docs/org + docs validator | P0 | High | Low | M | AG-001-01 | – | AG-001-01-brief.md | ACCEPTED (VERIFIED by CEO) | sha256 + tests re-run by CEO; revision 1 for review findings F-10..F-14 |
| T-001-02 | PROMPT-001 | Stack-neutral eng docs, CLAUDE.md, security baseline, CI, templates | P0 | High | Medium | M | AG-001-02 | – | AG-001-02-brief.md | ACCEPTED (review F-01..F-17 fixed or recorded) | independent review pending |
| T-001-03 | PROMPT-001 | Stack evaluation, blueprint, system overview, repo structure | P0 | High | High | L | AG-001-03 | – | AG-001-03-brief.md | COMPLETED (owner approved D-010, D-013) | CEO checks pending |
| T-001-04 | PROMPT-001 | Independent security review of PR #1 and GitHub config | P0 | High | Medium | S | AG-001-04 | T-001-02 | brief in coordinator message | ACCEPTED | report security-review.md |
| T-001-05 | PROMPT-001 | Independent review of PR #1 | P0 | High | Medium | S | AG-001-05 | T-001-01, T-001-02 | AG-001-05 prompt | ACCEPTED | report AG-001-05-report.md |
| T-001-06 | PROMPT-001 | Claude Code terminal workflow validation (§6.2) | P1 | Medium | Low | XS | AG-001-06 | T-001-02 | AG-001-06-brief.md | ACCEPTED (VERIFIED) | CEO checked diff and clean status |
| T-001-07 | PROMPT-001 | Approved stack skeleton: pnpm+Turborepo monorepo, Medusa 2.23.0 backend, Next.js 16 storefront, docker-compose Postgres/Redis, stack-ci.yml, dev docs | P0 | High | High | L | AG-001-07 | T-001-03, T-001-08 | AG-001-07-brief.md | ACCEPTED (VERIFIED: Stack CI run 45732706784 green on d0533e3) | CEO checked diff, .env.example placeholders, docs/tests; CI is the independent build check (CEO sandbox has Node 22 only) |
| T-001-08 | PROMPT-001 | Verification spike for the approved stack (V-1..V-11) | P0 | High | High | M | AG-001-08 | T-001-03 | AG-001-08-brief.md | ACCEPTED | V-11 FAIL led to D-016; EE packages led to D-017; docs/architecture/verification-spike.md |
| T-002-00 | PROMPT-002 | CEO: audit, checklist, contracts v1 to v2.2, market and checkout rules, decisions, integration, acceptance, final report | P0 | High | Medium | L | CEO-002 | – | PROMPT-002 §3, §4, §24 to §26 | ACCEPTED (VERIFIED by CEO) | contract reviewed by AG-002-06a |
| T-002-01 | PROMPT-002 | Medusa backend: demo seed, NL/DE regions, test VAT/shipping, stripe-checkout provider, order_access module, checkout start, webhook pre-check, status route, store hardening | P0 | High | High | L | AG-002-01 | T-002-00 contract | AG-002-01-brief.md | ACCEPTED (VERIFIED by CEO) | PR #16 merged 6c44187; CEO ran integration 26/26 on f98b7f2 and on main 4b0fe0f; security B-01..B-05 fixed |
| T-002-02 | PROMPT-002 | Next.js NL/DE storefront: catalogue, PDP, cart, checkout handoff, return/cancel/order pages, security headers | P0 | High | Medium | L | AG-002-02 | T-002-01 | AG-002-02-brief.md | ACCEPTED (VERIFIED by CEO via real E2E) | PR #15 merged ebeb1b5; axe defect fixed in 7799f87 |
| T-002-03 | PROMPT-002 | E2E workflow with real Stripe TEST mode, Playwright desktop+mobile, performance baseline | P0 | High | High | M | AG-002-03 | T-002-01, T-002-02, D-020 | AG-002-03-brief.md | ACCEPTED (VERIFIED by CEO) | PR #13 merged 4b0fe0f; CEO read run 45879860157 log (17/17) |
| T-002-04 | PROMPT-002 | Dockerfiles, Arm check (owner's Mac), staging design and readiness checklist, troubleshooting | P1 | Medium | Medium | M | AG-002-04 | – | AG-002-04-brief.md | ACCEPTED (Arm: agent-reported, Mac run seen in RC transcript) | PRs #12 and #19 merged; R-014 reduced, not closed |
| T-002-05 | PROMPT-002 | Independent security review of #12, #13, #15, #16, #19 and re-review of fixes | P0 | High | Medium | M | AG-002-05 | T-002-01..04 | coordinator brief | ACCEPTED | PR #17 merged 467d94b; 0 critical, 0 high |
| T-002-06 | PROMPT-002 | Independent reviews: contract review (06a) and integrated code review (06) | P0 | High | Medium | S | AG-002-06a, AG-002-06 | T-002-00, merges | CEO prompts | ACCEPTED | AG-002-06a-contract-review.md, AG-002-06-code-review.md |

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: added PROMPT-001 tasks.
- 2026-11-26 PROMPT-001 CEO: added T-001-04..06.
- 2026-11-26 PROMPT-002 CEO: added T-002-00..06.
