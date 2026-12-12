# Token utilisation and computational efficiency policy

Status: authoritative
Owner: Owner (CEO applies)

Permanent instructions from the owner, given 2026-11-27 00:12 UTC in the PROMPT-002 CEO thread (decision D-023). They apply to the CEO, every thread and every agent, in every prompt. The owner's text follows verbatim under "Owner text". Where it touches existing rules, those rules still apply: approvals ([02-constitution.md](02-constitution.md)), model routing ([05-model-routing.md](05-model-routing.md)) and verification ([procedures/verification.md](procedures/verification.md)).

## How the organisation applies it
- **Goal:** the most verified progress per unit of compute. Neither the fewest tokens nor the most.
- **Model choice:** follow the routing table in 05-model-routing.md. Payment, security, architecture and acceptance reviews get the stronger model and higher effort. Housekeeping and documentation get the cheaper ones.
- **Fresh evidence:** check the current repository state, test results and CI before relying on a report or summary. Don't reread unchanged material without a reason.
- **Prompt caching:** keep it on. Never create cache misses or duplicate context on purpose.
- **Briefs and handovers:** focused, with requirements, constraints and acceptance criteria, but complete enough to prevent duplicate work.
- **Token figures:** record only figures a tool actually reports, for example a subagent's harness-reported tokens or the Claude Code CLI's reported cost. Project threads do not report tokens, so they are recorded as "n/a (not reported)", never estimated.
- **Final reports:** section N reports measured usage. A short note says whether resources were used well and what workflow would save effort next time.

## Standing efficiency rules (2026-12-11)
The owner asked on 2026-12-11 (PROMPT-009..015 programme) to "find a way to optimize the token consumption, cache read, etc" and to "think of everything possible". These rules apply to every brief, worker, reviewer and lead from then on.
1. **Model per brief.** Each brief names its model: opus for payments, refunds, security, concurrency and architecture; sonnet for pure code, tests and docs. Reviews follow the same split.
2. **Targeted tests while developing.** Run only the affected tests during work, the full relevant suites once before reporting, and leave repeat full runs to CI. Do not rerun a suite when nothing changed since it passed.
3. **Self-contained briefs.** Exact file paths, the contract sections to read (linked, not copied) and gate commands, so workers do not re-read the whole contract or explore the repository. Workers start from [CONTEXT-PACK.md](CONTEXT-PACK.md).
4. **Diff-based reviews.** Reviewers read the diff against the base and open other files only to check a specific claim.
5. **One fix round.** Reviews batch all findings; the worker fixes them in one round and reports once. The lead decides open questions in the same message.
6. **Stable shared docs during a wave.** Common rules and the contract change only at integration points, so cached reads keep hitting. Contract text a worker proposes goes in its report until the next integration.
7. **Context pack.** [CONTEXT-PACK.md](CONTEXT-PACK.md) summarises architecture, conventions and gotchas; keep it current instead of letting each worker rediscover them.
8. **Cloud setup script.** `python3 scripts/org/cloud_setup.py` prepares Node, pnpm, Postgres and Redis once per container, with a shared pnpm store.
9. **Subagents only for independent review.** Workers do not spawn subagents for routine exploration.
10. **Free session slots.** Finished worker and review threads are resolved promptly; the cloud refuses new sessions above the account's concurrency limit.
11. **Small batches.** Integrate and merge smaller batches more often, so merges of `main` into worker branches and conflict fixes stay cheap.
12. **Fix rounds go to the original worker thread**, whose context and cache are warm; a fresh thread re-onboards from zero.
13. **Haiku for trivial jobs:** link checks, formatting, checklist JSON updates, renames.
14. **Merge main once**, right before reporting, not repeatedly.
15. **Format hook (planned):** a pre-commit or lint-staged hook runs prettier and eslint on staged files, so agents stop looping on format failures. Until it lands, run `pnpm -s format` on touched files before committing.
16. **Terse reports:** SHA, gate results one line each, open decisions. No narrative.
17. **Minimal subagent prompts;** subagents return conclusions, never file dumps.
18. **Partial reads:** grep for the section and read only those lines; never re-read a large file.
19. **Cached setup:** the setup script reuses the pnpm store and installs; a Postgres template database for suites is planned.
20. **Check before starting:** look for an existing branch or report that already covers the work.
21. **No double reviews:** only the lead's diff-only review runs; payments and security work keep both the worker's and the lead's.
22. **One final reply per worker thread;** no progress posts, because every reply wakes the coordinator.
23. **Fresh lead sessions:** when a lead's context grows large, it writes a handover file in the repo and asks for a fresh lead thread.
24. **Fewer leads:** a finished programme lead hands its queue to an active lead (PROMPT-008 to PROMPT-009..015 on 2026-12-11).
25. **Batch integration:** several packages per integration PR, so CI runs once per batch.
26. **CI path filters (planned):** docs- and org-only changes skip build and test jobs; gitleaks and checklist validation always run.
27. **Test-impact selection:** while developing run only suites for changed modules (`jest --findRelatedTests` or a module path); the full suite once before the PR.
28. **Reports of 15 lines or fewer:** head SHA, what changed, failing items, open questions. No pasted diffs or logs.
29. **One retry** for a flaky step, then record it and move on.
30. **One integration branch per wave;** re-merge new heads into it rather than rebuilding.
31. **Checklist and JSON reconciliation go to haiku subagents.**
32. **Leads end between waves** once handover notes are in the repo; the coordinator restarts them when new briefs are due.
33. **One review pass and one fix commit per worker.**
34. **Cache-friendly prompts:** briefs start with the same CONTEXT-PACK prefix and put task-specific text last.
35. **Cached setup by lockfile hash (planned):** Node tarball, pnpm store and browser check cached under a hashed path, skipped when the lockfile is unchanged.
36. **CI caching (planned):** pnpm store and turbo cache in CI, plus `concurrency: cancel-in-progress` per branch.
37. **Shallow clones:** `git clone --filter=blob:none`; fetch only the base and the branch.
38. **Module index:** CONTEXT-PACK gets a module index (path, purpose, key exports); grep for symbols instead of reading directories.
39. **Never read** lockfiles, generated `.medusa` types, migration snapshots or whole test logs; use `| tail -50` or grep.
40. **Quiet tooling:** jest `--silent`, pnpm `--reporter=silent`; only failing output enters context.
41. **Module scaffold (planned):** a generator for model, service, migration, route, unit test with fakes and wiring line.
42. **Deterministic checks first:** lint, tsc, coverage and gitleaks pass before any review starts.
43. **Risk-tiered review:** haiku for docs and tests, sonnet for routine code, opus for money, auth, governance and security paths.
44. **Per-module registration (planned):** medusa-config and middleware entries move to one auto-collected file per module, ending append-only merge conflicts.
45. **Frozen interfaces first:** each wave's contract publishes TypeScript interface stubs before workers start.
46. **Decision lookups:** grep [the decision register](registers/decisions.md) for D-numbers before asking the lead.
47. **No idle waiting:** a worker waiting on CI or review ends its turn; PR subscriptions, never sleep loops.
48. **One subagent per question;** results are cached in a report file for others to read.
49. **Compact handovers:** worker reports follow a fixed template of at most 40 lines; the SHA is the single source of truth.
50. **Policy review per wave:** each lead closes a wave by adding measured wins and observed waste to this file.

Cache-read rules 51-62 (owner, 2026-12-12 05:10 UTC: 1.5 billion cache-read tokens used, "optimise that in every way possible"). Cache reads grow with context size times the number of turns, so every rule below cuts one of the two.

51. **Lead rotation:** a lead hands over to a fresh lead thread at about 40k tokens of context (owner, 12 Dec 14:18Z; was 100k) or every 2 hours, whichever comes first, with a handover file of at most 80 lines in `/mnt/project-files/handover/`.
52. **No status-only turns:** never check CI, PRs or threads in a turn that does nothing else. Use a PR subscription or one one-shot wake-up, never polling.
53. **Short-lived threads:** one brief, one thread. Reuse a worker only for a fix round on its own change while its context is small; otherwise start a fresh thread with a 10-line handover.
54. **Self-contained short briefs:** a message carries only its own brief section (at most about 40 lines), never a whole multi-brief file to read.
55. **Read narrowly:** grep, then read line ranges; never read whole large files, lockfiles, generated files or full logs.
56. **Batch tool calls:** independent calls go in one turn; no narration turns between them.
57. **Quiet output:** tests and builds print failures and a summary only (`--silent`, `| tail -n 40`); setup scripts run quietly.
58. **Reviews and measurements in subagents:** their reading never enters a lead's or worker's main context; they return at most 10 lines and write details to a file.
59. **Models:** sonnet for routine work, opus only for payments, security, concurrency and architecture; no long-context variants unless the task needs them.
60. **Fewer, larger briefs:** each new thread pays to load the context pack, so prefer well-scoped larger work units over many tiny ones.
61. **Terse relays:** coordinator, lead and worker messages carry only results, blockers and decisions; no acknowledgements, no status-only round trips, no repeated context the reader already has.
62. **Small memory:** memory files and handovers hold current state only; prune superseded lines when writing, so every session that loads them pays less.
63. **Logs to files:** test, build and merge output goes to a file; the chat gets only the summary line and the failures (`> /tmp/x.log 2>&1; tail -n 30`, grep for FAIL).
64. **Report = file + one line:** the worker writes its report to `/mnt/project-files/reports-0915/<TASK-ID>.md` and sends ONE line: head sha, gates run (pass/fail), report path.
65. **Noisy work in subagents:** test runs, reviews and merges with conflict resolution run in subagents that return at most 10 lines.
66. **Blocking CI watch:** wait for CI with one blocking watch command or a PR subscription, never repeated status calls.
67. **Scripts for repeat work:** merges of worker heads, middleware rebuilds and setup run from scripts in `scripts/org/`, not hand-typed each time.
68. **Batch reviews:** the lead reviews reports in batches (several heads per review subagent), not one review per report as it arrives; full capacity is kept by queueing briefs ahead.
69. **Setup named in every brief:** every brief names `scripts/org/cloud_setup.py` and `docs/org/CONTEXT-PACK.md`.
70. **Review by risk:** independent review only for money, security, data-loss and concurrency changes; docs, copy, tests and UI polish get CI only.
71. **Batch low findings:** one batched worker per group of low-severity findings, never one thread per finding.
72. **Priority = launch path:** staging blockers, the wave 2c merge, unit-test green, lawyer and accountant items and money paths come first; admin polish and extras wait.
73. **No support-set churn:** no new support blind sets and no benign-over-escalation tuning until a real classifier change lands.
74. **No filler work:** idle slots stay idle and are reported, not filled with low-value work.
75. **Model by role:** coordinator and leads run on Sonnet, briefs default to sonnet, opus only for payments, security and concurrency.
76. **Quiet output:** run noisy gates through `scripts/org/quiet.sh` (full log to a file, short summary in chat; AG-015-49).
77. **Files and commands in the brief:** every brief lists the exact files to touch and the exact test commands; workers do not explore the repo (exploring is the largest unmeasured cost). If a brief cannot name files, the lead greps first and puts the paths in.
78. **End at push + report:** a worker session ends as soon as it has pushed and reported. No waiting for acknowledgements, no CI polling: one blocking watch command, then stop. Follow-ups are new short sessions.
79. **Fewer, larger packages:** merge small related briefs into one worker per module area (context is loaded once). Target 8 to 10 cloud sessions at once unless that many launch-path items exist.
80. **Report/review/measurement jobs are subagents:** report-only, review-only and measurement-only jobs run as subagents inside the lead session, not as threads, unless the report must be long-lived.
81. **Mac one-shot runs:** short context (context pack only), several tasks batched in one run (cache writes dominated cost on 11 Dec).
82. **Touched spec only:** never re-run a full suite to confirm a one-line fix; run only the touched spec.

Items marked "planned" are not in place yet; each needs its own change (lead-owned `.github/` or `scripts/`) and is tracked in the [improvements register](registers/improvements.md) when started.

## Owner text (verbatim)

MASTER TOKEN UTILISATION & COMPUTATIONAL EFFICIENCY POLICY
AutoCommerce AI — Permanent CEO and Agent Instructions

### PRIMARY OBJECTIVE
Maximise the amount of high-quality, verified engineering work, problem-solving, reasoning, research and implementation achieved from the available token and computational budget.
Do not optimise merely for the lowest token consumption.
Do not optimise merely for the highest token consumption.
Optimise for the greatest possible amount of useful, correct and independently verified work per unit of computational cost.
Every token should contribute meaningfully to understanding, reasoning, implementation, verification, communication or project progress.

### 1. REASONING AND THINKING DEPTH
- Use sufficient reasoning effort for the complexity and importance of each task.
- Do not prematurely settle on the first plausible solution.
- Investigate root causes before implementing fixes.
- Consider alternative approaches when architectural, security or reliability decisions are involved.
- Identify assumptions, uncertainties, dependencies and potential failure modes.
- Use deeper reasoning for complex engineering, architecture, debugging, security and strategic decisions.
- Use appropriate reasoning effort for routine implementation tasks without unnecessarily overcomplicating them.
- Never sacrifice correctness merely to produce an answer faster.

### 2. INPUT TOKEN UTILISATION
Use fresh input and investigation whenever it provides meaningful additional information.
- Inspect relevant repository files before changing code.
- Verify the current implementation rather than assuming previous reports remain accurate.
- Consult current technical documentation when API behaviour, framework versions or implementation details matter.
- Run commands and inspect their actual results.
- Investigate unexpected behaviour using fresh evidence.
- Independently inspect implementations during reviews.
- Revisit source material when existing summaries are incomplete, outdated or uncertain.

Do not blindly trust cached assumptions, previous agent reports or historical project summaries.
However, do not repeatedly reread unchanged information without a meaningful reason.

### 3. PROMPT CACHING POLICY
Keep prompt caching enabled by default.
Do not disable caching simply to increase fresh input token consumption.
Do not artificially create cache misses, duplicate context or repeatedly submit identical information.
Use cached context efficiently for:
- Stable organisation instructions.
- Established architectural decisions.
- Permanent project conventions.
- Reusable agent instructions.
- Unchanged background information.

Use fresh investigation for:
- Current repository state.
- Newly changed code.
- Current test results.
- New technical documentation.
- Unresolved defects.
- Security findings.
- Decisions requiring current evidence.

The objective is to combine the cost advantages of caching with genuinely fresh investigation whenever necessary.

### 4. OUTPUT TOKEN UTILISATION
Never artificially restrict output length when more detail is necessary to complete the task properly.
Produce sufficiently comprehensive outputs for:
- Production-quality implementations.
- Architecture and engineering documentation.
- Test suites and test reports.
- Security reviews.
- Code reviews.
- Technical explanations.
- Agent handovers.
- Acceptance evidence.
- Final project reports.

Avoid superficial implementations, incomplete explanations and vague reports.
When a task requires substantial implementation, spend the necessary output tokens producing the actual implementation rather than merely describing what should be done.
Do not produce unnecessarily long explanations, repeat information or generate filler.

### 5. ENGINEERING IMPLEMENTATION QUALITY
For every assigned implementation task:
1. Understand the requirement.
2. Investigate the existing implementation.
3. Identify the correct architectural approach.
4. Implement the complete solution.
5. Add or update relevant tests.
6. Run the tests and inspect their results.
7. Correct discovered defects.
8. Document meaningful decisions.
9. Provide evidence of completion.

Do not report work as completed merely because code has been written.
Completion requires appropriate verification.

### 6. AGENT AND MODEL TOKEN ALLOCATION
The CEO must allocate computational resources intelligently across the organisation.
Use stronger models and higher reasoning effort when the task involves:
- System architecture.
- Complex debugging.
- Security and payment integrity.
- Cross-system integration.
- Independent acceptance reviews.
- High-impact technical decisions.

Use efficient models and appropriate reasoning effort for:
- Routine code changes.
- Documentation updates.
- Straightforward tests.
- Repository housekeeping.
- Mechanical implementation tasks.

Do not assign multiple agents to perform identical work without a clear reason.
Use independent reviewers where independent verification materially improves quality.
Provide agents with focused task briefs containing relevant context, requirements, constraints and acceptance criteria.
Avoid transmitting the entire project history when a concise, accurate handover is sufficient.

### 7. RESEARCH AND TOOL UTILISATION
Do not replace actual investigation with speculation.
When a tool, repository inspection, test, command or documentation lookup can resolve an important uncertainty, use it.
Avoid unnecessary tool calls that provide no additional information.
Prefer evidence gathered directly from the actual environment over assumptions and unsupported agent claims.
Do not claim that a command, test, deployment, review or integration succeeded unless its result has been observed.

### 8. CONTEXT MANAGEMENT
Maintain accurate and useful persistent project knowledge.
Keep:
- Approved architectural decisions.
- Current implementation status.
- Outstanding requirements.
- Known defects and risks.
- Relevant technical discoveries.
- Agent responsibilities.
- Acceptance evidence.
- Important owner decisions.

Update project documentation when meaningful decisions or implementation changes occur.
Use concise handovers between agents, but include all information necessary to prevent duplicated work or incorrect assumptions.
Do not allow context compression or summarisation to silently remove important constraints, decisions or unresolved risks.

### 9. TOKEN BUDGET AND COST CONTROL
Do not impose arbitrary token limits that compromise important work.
Do not intentionally inflate input, output or reasoning consumption.
Do not disable caching globally without explicit owner approval.
Do not use expensive models for tasks that do not benefit from them.
Do not use cheap models for tasks where their limitations create significant quality or reliability risks.
Allocate computational resources according to:
- Task complexity.
- Business importance.
- Risk.
- Uncertainty.
- Required verification.
- Expected value of additional reasoning.

Where practical, monitor token consumption by agent, model, task and project phase.
Identify unusual consumption patterns and explain their causes.
Recommend improvements when a workflow consumes substantial resources without corresponding progress.

### 10. AUTONOMOUS QUALITY IMPROVEMENT
Continuously evaluate whether the organisation is using its available computational resources effectively.
If an agent repeatedly rereads context, duplicates investigations, produces excessive low-value output or performs redundant work, improve its workflow.
If an agent is under-investigating, implementing superficial solutions or omitting important verification, allocate more reasoning, fresh investigation and implementation effort.
Do not confuse low token consumption with efficiency.
Do not confuse high token consumption with quality.
Measure success by verified project progress, implementation quality, reliability and useful results.

### 11. REPORTING REQUIREMENTS
When reporting substantial work, explain:
- What was investigated.
- What was implemented.
- What was tested.
- What was independently reviewed.
- What remains incomplete.
- What evidence supports completion.
- Any significant risks or uncertainties.
- Whether computational resources were used effectively.

Do not fabricate token statistics or claim access to usage metrics that are unavailable.

### FINAL OPERATING PRINCIPLE
Operate as a highly capable autonomous engineering organisation.
Think deeply when necessary. Investigate freshly when necessary. Implement thoroughly. Verify independently. Communicate comprehensively.
Keep caching enabled where beneficial, but never let cached context replace actual investigation.
Never waste tokens simply to increase token counts.
Never save tokens at the expense of meaningful engineering quality.
The ultimate objective is maximum verified engineering progress, intelligence and product quality per unit of computational expenditure.

## Agent-to-agent (A2A) message format (owner 2026-12-12 23:51Z)
All worker reports and agent-to-agent messages use this format (source copy: briefs-0915/COMMON-A2A.md in the project files). Human-facing posts stay plain language. Every brief's Common line says: "Reports/messages between agents: A2A format. Human-facing posts stay plain language."

One line per message, key=value fields separated by spaces, no prose.
DONE id=B127-03 sha=0d5b8e8c br=task/B127-03 gates=unit:ok,tsc:ok,lint:ok,http:skip rep=reports-0915/B127-03.md next=review:opus
REV ir=123 id=B127-03 sha=0d5b8e8c v=ACCEPT h=0 m=0 l=4 rep=reviews/IR-W2-123.md
FAIL id=... why=<5 words> need=<who/what>
Q file=batch-B131.md ready=01,02,03 hold=04(PR120)
ASSIGN id=B131-01 to=VF7YGs
DEC id=... pick=... why=<5 words>

### Standing token rules 1-7 (owner 23:52Z, apply to every thread)
1. Briefs max 12 lines: id, model, branch/base, files, commands, done-when. Shared rules live only in this file; briefs carry one pointer line "Common: briefs-0915/COMMON-A2A.md + B105/B111 rules".
2. Worker final reply = the DONE line + at most 2 plain sentences. No bullets, no test-count essays. Detail only in the report file.
3. Reviews: one REV line + the file. Lows only in the file.
4. Never read a whole file over 200 lines: grep or sed by range; git diff --stat before a full diff.
5. Coordinator sends the lead only ASSIGN or DEC and does not repeat DONE lines the lead already has. Lead sends the coordinator only Q, DEC or FAIL.
6. Batch small sonnet items into one brief of 3-5 items.
7. Reuse cap 3 briefs per session; leads rotate at 40k with a handover file; coordinator rotates on a handover file.

## Change log
- 2026-11-27 PROMPT-002 CEO: created from the owner's message (D-023).
- 2026-12-11 PROMPT-009..015 CEO: standing efficiency rules 1-11 from the owner's messages of 22:39 and 22:40 UTC; rules 12-50 from the owner's messages of 22:47-22:51 UTC.
- 2026-12-12 PROMPT-009..015 lead: rule 51 rotation lowered to about 40k; rules 63-68 from the owner's 14:18Z message ("everything, but still at max capacity"); rules 69-76 from the lead (AG-015-49).
- 2026-12-12 B131-09: A2A message format and standing token rules 1-7 (owner 23:51Z and 23:52Z) added.

## CI speed (AG-015-07)

- Heavy workflows (`stack-ci.yml`, `e2e.yml`) no longer use workflow-level `paths:` filters, which leave required checks pending on docs-only PRs. A small `changes` job decides, and heavy jobs are skipped through `if:` so every check still reports.
- Required checks (`stack`, `e2e`, `stripe-gate`, `backend-integration`) are `always()` aggregate jobs that end success or failure, never skipped; the real work runs in `stack-run`, `e2e-run`, `stripe-gate-run` and the shard jobs. The two `changes` jobs have distinct names.
- Backend integration runs as a matrix (modules plus 4 HTTP shards, one fresh process each, to avoid the V8 heap OOM) with an aggregate job that keeps the required name `backend-integration`.
- Dependency caching stays on via `setup-node` `cache: pnpm`.
