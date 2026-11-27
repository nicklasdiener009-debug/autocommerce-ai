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

## Change log
- 2026-11-27 PROMPT-002 CEO: created from the owner's message (D-023).
